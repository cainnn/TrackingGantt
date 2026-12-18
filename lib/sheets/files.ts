import { saveAs } from 'file-saver'
import { address, DEFAULT_COLS, DEFAULT_ROWS, MAX_COLS, MAX_ROWS, newGrid, position, type CellMap, type GridData } from './model'
import { sheetValues, asNumber } from './formulas'
import { emptyFormat, normalizeFormat, type CellStyle } from './format'

export async function openSheetFile(file:File){
  if(!/\.(xlsx|xls|csv)$/i.test(file.name))throw new Error('请选择 Excel 或 CSV 文件')
  const {openValueBook,checkImportFile}=await import('../client/importWorkbook')
  checkImportFile(file)
  const book=openValueBook(await file.arrayBuffer(),file.name)
  return {
    names:book.names,
    read(name:string,header=false){
      const labels:Record<number,string>={}
      const cells:CellMap={}
      let rows=DEFAULT_ROWS,cols=DEFAULT_COLS
      book.read(name,{rows:MAX_ROWS,cols:MAX_COLS},(row,col,text)=>{
        cols=Math.max(cols,col)
        if(header&&row===1){labels[col]=text;return}
        if(header)row--
        rows=Math.max(rows,row)
        cells[address({row,col})]=/^[=']/.test(text)?"'"+text:text
      })
      if(!Object.keys(cells).length&&!Object.keys(labels).length)throw new Error('工作表为空，请更换工作表或文件')
      const grid=newGrid({rows,cols,cells})
      return header?{...grid,format:normalizeFormat({labels},grid,cells)}:grid
    },
  }
}

export type WorkbookExport={name:string;tabs:Array<GridData&{name:string}>}

const argb=(s:string)=>'FF'+s.slice(1).toUpperCase()
const formats={general:'General',text:'@',number:'#,##0.00',integer:'#,##0',percent:'0.##%',currency:'"¥"#,##0.00',date:'yyyy-mm-dd'}
const thin={style:'thin' as const,color:{argb:'FF516175'}}

// Export typed values, never executable formula strings or external references.
export async function exportWorkbook(data:WorkbookExport){
  const {default:ExcelJS}=await import('exceljs')
  const book=new ExcelJS.Workbook()
  for(const grid of data.tabs){
    const fmt=grid.format??emptyFormat()
    const offset=Object.keys(fmt.labels).length?1:0
    const ws=book.addWorksheet(grid.name,offset?{views:[{state:'frozen',ySplit:1}]}:{})
    const display=sheetValues(grid)
    ws.properties.defaultColWidth=20
    ws.properties.defaultRowHeight=24
    for(const [col,width] of Object.entries(fmt.widths))ws.getColumn(+col).width=width/7
    for(const [row,height] of Object.entries(fmt.heights))ws.getRow(+row+offset).height=height*.75
    if(offset){
      ws.getRow(1).height=24
      for(const [col,label] of Object.entries(fmt.labels)){
        const cell=ws.getCell(1,+col)
        cell.value=label
        cell.font={bold:true,color:{argb:'FF1F4269'}}
        cell.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FFE9F3FC'}}
        cell.alignment={horizontal:'center',vertical:'middle'}
      }
    }
    for(const key of new Set([...Object.keys(grid.cells),...Object.keys(fmt.styles)])){
      const p=position(key)!
      const cell=ws.getCell(p.row+offset,p.col)
      const s:CellStyle=fmt.styles[key]??{}
      const text=display(key),n=asNumber(text)
      const numeric=n!==null&&/^-?(0|[1-9]\d*)(\.\d+)?%?$/.test(text)&&text.length<16&&!grid.cells[key]?.startsWith("'")&&s.number!=='text'
      if(grid.cells[key])cell.value=numeric?n:text
      cell.numFmt=formats[s.number??(numeric&&text.endsWith('%')?'percent':'general')]
      cell.alignment={vertical:'middle',horizontal:s.align,wrapText:!!s.wrap||text.includes('\n')}
      cell.font={size:(s.size??13)*.75,bold:s.bold,italic:s.italic,underline:s.underline,strike:s.strike,
        color:s.color?{argb:argb(s.color)}:undefined}
      if(s.fill)cell.fill={type:'pattern',pattern:'solid',fgColor:{argb:argb(s.fill)}}
      if(s.border)cell.border={
        top:s.border&1?thin:undefined,right:s.border&2?thin:undefined,
        bottom:s.border&4?thin:undefined,left:s.border&8?thin:undefined,
      }
    }
    for(const m of fmt.merges)ws.mergeCells(m.top+offset,m.left,m.bottom+offset,m.right)
  }
  const buffer=await book.xlsx.writeBuffer()
  saveAs(new Blob([buffer],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}),
    data.name.replace(/[\\/:*?"<>|]/g,'_')+'.xlsx')
}
