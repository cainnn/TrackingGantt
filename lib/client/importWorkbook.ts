import * as XLSX from 'xlsx'
import { MAX_IMPORT_FILE, MAX_IMPORT_TASKS } from '../importPlan'
import { CUSTOM_FIELDS_SHEET } from '../taskCustomFields'
import { TASK_FIELDS_SHEET } from '../taskAttributeTransfer'
import { excelSerial, readExcelMetadata, readProjectSettings } from './excelImport'

export interface FileRow { number: number; cells: string[]; largeNumbers?:number[] }
export interface ImportSheet {
  name: string
  rows: FileRow[]
  headerRow: number
  ganttExport: boolean
  columns: number[]
}
export type ImportBook = ReturnType<typeof openImportBook>
export type CsvDelimiter = 'auto' | ',' | ';' | '\t' | '|'
export const MAX_COLUMNS = 200
const MAX_CELLS = 500000
const headerName = /^(任务名称|任务名|任务标题|任务名称\s*\/\s*标题|标题|task name(?:\s*\/\s*title)?|task title|summary|name)$/i
const wbsName = /^wbs(?:\s*(?:编号|number|no\.?|#))?$/i

export function checkImportFile(file: Pick<File,'name'|'size'>) {
  if (!/\.(xlsx|xls|csv|mpp)$/i.test(file.name)) throw new Error('请选择 Excel、CSV 或 MS Project 文件')
  if (file.size > MAX_IMPORT_FILE) throw new Error('文件超过 20 MB，请拆分后导入')
  if (!file.size) throw new Error('文件为空，请更换文件')
}

function decodeCsv(data: ArrayBuffer) {
  const bytes = new Uint8Array(data)
  if (bytes[0] === 255 && bytes[1] === 254) return new TextDecoder('utf-16le').decode(data)
  if (bytes[0] === 254 && bytes[1] === 255) return new TextDecoder('utf-16be').decode(data)
  try { return new TextDecoder('utf-8', { fatal: true }).decode(data) }
  catch { return new TextDecoder('gb18030', { fatal: true }).decode(data) }
}

function getSeparator(text: string): string {
  const choices = [',',';','\t','|']
  const samples: number[][] = []
  let quoted = false, counts = choices.map(() => 0)
  // A people column can contain more commas than the file has field separators.
  // Prefer the delimiter that consistently produces the same width across records.
  for (const char of text.slice(0, 65536) + '\n') {
    if (char === '"') { quoted = !quoted; continue }
    if (quoted) continue
    const i = choices.indexOf(char)
    if (i !== -1) counts[i]++
    if ((char === '\n' || char === '\r') && counts.some(Boolean)) {
      samples.push(counts)
      if (samples.length === 30) break
      counts = choices.map(() => 0)
    }
  }
  const scores = choices.map((_, i) => {
    const widths = samples.map(row => row[i]).filter(Boolean)
    const consistent = Math.max(0,...widths.map(w => widths.filter(n=>n===w).length))
    return consistent * 10000 + widths.length * 100 + Math.min(99, samples[0]?.[i] ?? 0)
  })
  return choices[scores.indexOf(Math.max(...scores))]
}

function readWorkbook(data:ArrayBuffer,filename:string,delimiter:CsvDelimiter) {
  checkImportFile({name:filename,size:data.byteLength})
  const csv = /\.csv$/i.test(filename)
  if (!csv) {
    const bytes = new Uint8Array(data)
    const zip = bytes[0]===0x50 && bytes[1]===0x4b && bytes[2]===3 && bytes[3]===4
    const ole = [0xd0,0xcf,0x11,0xe0,0xa1,0xb1,0x1a,0xe1].every((v,i)=>bytes[i]===v)
    const biff = bytes[0]===9 && [0,2,4,8].includes(bytes[1])
    if (!zip && !(/\.xls$/i.test(filename) && (ole || biff)))
      throw new Error('文件内容不是有效的 Excel 工作簿，请另存为 .xlsx 或 CSV 后重试')
  }
  const text = csv ? decodeCsv(data) : ''
  if (text.includes('\0')) throw new Error('CSV 文件包含无法识别的内容，请另存为 UTF-8')
  const separator = csv ? (delimiter === 'auto' ? getSeparator(text) : delimiter) : undefined
  // Keep CSV values as entered. Excel serial dates are wall times, never JS local Date instances.
  const wb = csv
    ? XLSX.read(text, { type: 'string', raw: true, FS: separator, cellFormula: false })
    : XLSX.read(data, { type: 'array', cellNF: true, cellDates: false })
  const visible = wb.SheetNames.filter((name,i)=>!wb.Workbook?.Sheets?.[i]?.Hidden&&wb.Sheets[name]?.['!ref'])
  if(!visible.length)throw new Error('找不到含数据的可见工作表')

  // Reject very large or sparse worksheet ranges before running any sheet_to_json conversion.
  for (const s of Object.values(wb.Sheets)) {
    const ref = s['!ref']
    if (!ref) continue
    const {s: start, e: end} = XLSX.utils.decode_range(ref)
    const height = end.r - start.r + 1, width = end.c - start.c + 1
    if (height > MAX_IMPORT_TASKS + 100 || width > MAX_COLUMNS || height * width > MAX_CELLS)
      throw new Error('表格范围过大，请移除多余空行和空列。每张表最多 1 万个任务、200 列和 50 万个单元格')
  }
  return {
    wb, separator, visible,
  }
}

// A shared sheet preserves absolute row/column positions, including gaps. Task
// import has separate metadata, automatic header detection and column trimming.
export function openValueBook(data:ArrayBuffer,filename:string){
  const {wb,visible:names}=readWorkbook(data,filename,'auto')
  return {names,read(name:string,limits:{rows:number;cols:number},put:(row:number,col:number,text:string)=>void){
    if(!names.includes(name))throw new Error('未找到所选工作表')
    const source=wb.Sheets[name]
    const {s,e}=XLSX.utils.decode_range(source['!ref']!)
    const date1904=!!wb.Workbook?.WBProps?.date1904
    for(let r=s.r;r<=e.r;r++)for(let c=s.c;c<=e.c;c++){
      const value=cellText(source[XLSX.utils.encode_cell({r,c})],date1904)
      if(!value)continue
      if(r>=limits.rows||c>=limits.cols)throw new Error('请将工作表整理到 '+limits.rows+' 行、'+limits.cols+' 列以内')
      put(r+1,c+1,value)
    }
  }}
}

export function openImportBook(data: ArrayBuffer, filename: string, delimiter: CsvDelimiter = 'auto') {
  const {wb,separator,visible}=readWorkbook(data,filename,delimiter)
  const hidden = new Set([CUSTOM_FIELDS_SHEET, TASK_FIELDS_SHEET, '项目设置'])
  const names=visible.filter(name=>!hidden.has(name))
  if (!names.length) throw new Error('找不到含任务数据的可见工作表')
  return {
    names, separator, ...readProjectSettings(wb), ...readExcelMetadata(wb),
    sheet(name: string) {
      if (!names.includes(name)) throw new Error('未找到所选工作表')
      return readSheet(wb.Sheets[name], name, !!wb.Workbook?.WBProps?.date1904)
    },
  }
}

function cellText(cell: XLSX.CellObject | undefined, date1904: boolean): string {
  if (!cell) return ''
  if (cell.f && cell.v == null) return '#未计算公式'
  if (cell.v == null) return ''
  if (cell.t === 'e') return cell.w ?? '#错误'
  if (typeof cell.v === 'number') {
    const fmt = String(cell.z ?? '')
    if (XLSX.SSF.is_date(fmt) && !/^\[[hms]+\]/i.test(fmt)) {
      const date = excelSerial(cell.v, cell.v < 1 ? false : date1904)
      if (date) return date.replace(/T00:00:00$/, '').replace('T', ' ')
    }
    if (fmt.includes('%')) return Number((cell.v * 100).toFixed(8)) + '%'
    if (/^0{2,}$/.test(fmt) && cell.w) return cell.w
  }
  return String(cell.v)
}

function readSheet(sheet: XLSX.WorkSheet, name: string, date1904: boolean): ImportSheet {
  const {s, e} = XLSX.utils.decode_range(sheet['!ref']!)
  const rows: FileRow[] = []
  for (let r = s.r; r <= e.r; r++) {
    const cells: string[] = []
    const largeNumbers:number[]=[]
    for (let c = s.c; c <= e.c; c++) {
      const cell=sheet[XLSX.utils.encode_cell({r,c})]
      if (typeof cell?.v==='number' && Math.abs(cell.v)>=1e13) largeNumbers.push(c-s.c)
      cells.push(cellText(cell, date1904))
    }
    if (cells.some(v => v.trim())) rows.push({ number: r + 1, cells, ...(largeNumbers.length && {largeNumbers}) })
  }
  if (!rows.length) throw new Error('工作表为空，请更换工作表或文件')
  const header = rows.slice(0, 50).find(row => row.cells.some(v => headerName.test(v.trim()))) ?? rows[0]
  const wbs = header.cells.findIndex(v => wbsName.test(v.trim()))
  const title = header.cells.findIndex(v => headerName.test(v.trim()))
  const ganttExport = wbs >= 0 && title > wbs && header.cells.some(v => /^(MSP ID|MSP UID|计划开始日期|planned start date)$/i.test(v.trim()))
  if (ganttExport) {
    // GanttPRO moves a title left for each summary level and merges the remaining cells.
    let first = title
    while (first > wbs + 1 && !header.cells[first - 1].trim()) first--
    for (const row of rows) {
      if (row.number <= header.number) continue
      row.cells[title] = row.cells.slice(first, title + 1).filter(v => v.trim()).join(' ')
      row.cells.fill('', first, title)
    }
    const last = rows.at(-1)!
    if (last.number > header.number && !last.cells[wbs] && !last.cells[title] &&
        last.cells.filter(v => v.trim()).length === 1 && /https?:\/\/(?:www\.)?ganttpro\.com/i.test(last.cells.join(''))) rows.pop()
  }
  const active = header.cells.map((_,i) => i).filter(i => rows.some(r => r.cells[i].trim()))
  return {
    name, ganttExport, headerRow: header.number, columns: active.map(c => c + s.c),
    rows: rows.map(row => pickColumns(row,active)),
  }
}

function pickColumns(row:FileRow, indexes:number[]):FileRow {
  const selected:FileRow={number:row.number,cells:indexes.map(i=>row.cells[i])}
  if (row.largeNumbers) selected.largeNumbers=row.largeNumbers.map(i=>indexes.indexOf(i)).filter(i=>i>=0)
  return selected
}

// Trim columns which only contained decoration above the chosen header.
export function chooseHeader(sheet: ImportSheet, number: number | null) {
  const left = sheet.rows.filter(row => number === null || row.number >= number)
  const header = number === null ? undefined : left[0]
  const indexes = sheet.columns.map((_,i) => i).filter(i => left.some(r => r.cells[i].trim()))
  const headers = indexes.map(i => header?.cells[i]?.trim() || '列 ' + XLSX.utils.encode_col(sheet.columns[i]))
  const rows = left.slice(header ? 1 : 0).map(row => pickColumns(row,indexes))
  return { headers, rows }
}
