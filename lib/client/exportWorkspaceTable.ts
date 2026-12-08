export async function exportWorkspaceTable(name:string,columns:string[],rows:(string|number)[][]) {
  const XLSX=await import('xlsx')
  const book=XLSX.utils.book_new()
  const sheet=XLSX.utils.aoa_to_sheet([columns,...rows])
  sheet['!cols']=columns.map((_,i)=>({wch:Math.min(48,Math.max(13,...rows.slice(0,100).map(row=>String(row[i]??'').length*1.5)))}))
  XLSX.utils.book_append_sheet(book,sheet,name.slice(0,31))
  XLSX.writeFile(book,name+'.xlsx')
}
