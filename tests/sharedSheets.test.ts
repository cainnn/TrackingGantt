import {test} from 'node:test'
import assert from 'node:assert/strict'
import {extension,fillEdits,fromMatrix,parseTableText,pasteEdits,rangeValues,tableText} from '../lib/sheets/clipboard'
import {checkMergedWrite,emptyFormat,expandSelection,mergeIndex,normalizeFormat,restructureFormat,styleSelection,toggleMerge,withBorders} from '../lib/sheets/format'
import {asNumber,sheetValues,formattedValue,translateFormula} from '../lib/sheets/formulas'
import {address,columnName,MAX_ROWS,MAX_COLS,mergeChanges,newGrid,position,restructure,sheetAccess,sheetLoginTarget,
  sheetName,sheetPath,tabName,validateChanges,validateStructure} from '../lib/sheets/model'
import {openValueBook} from '../lib/client/importWorkbook'
import {projectViewStatus} from '../lib/projectViewer'

const a={row:1,col:1},b={row:2,col:2}
const p='22446688-abcd-4321-8abc-000000000001'
const s='22446688-abcd-4321-8abc-000000000002'

test('sharing a sheet preserves the project on sign-in without accepting redirects or granting project access',()=>{
  const q=new URLSearchParams({sheet:s,project:p})
  const url='/projects/'+p+'?sheet='+s
  assert.equal(sheetPath(p,s),url)
  assert.equal(sheetLoginTarget(q),url)
  assert.equal(sheetLoginTarget(q,p),url)
  assert.equal(sheetLoginTarget(q,s),'/projects/'+s)
  const index=new URLSearchParams({sheet:'all',project:p})
  assert.equal(sheetLoginTarget(index),'/projects/'+p+'?sheet=all')
  assert.equal(sheetLoginTarget(index,s),'/projects/'+s)
  assert.equal(sheetLoginTarget(new URLSearchParams()),'/dashboard')
  for(const value of ['//example.org',p+'?next=https://example.org','',p+'/../admin',s+'#hash']){
    assert.equal(sheetPath(value,s),null)
    assert.equal(sheetLoginTarget(new URLSearchParams({project:p,sheet:value})),'/dashboard')
  }
  const route='/api/projects/'+p+'/sheets'
  assert.equal(projectViewStatus(p,'GET',route,q),200)
  assert.notEqual(projectViewStatus(s,'GET',route,q),200)
  assert.notEqual(projectViewStatus(p,'POST',route,q),200)
})

test('sheet grants distinguish project managers, editors, contributors, commenters and bound viewers',()=>{
  const editor={project_access:'edit',project_right:'editor'} as const
  const limited={project_access:'view',project_right:'limited'} as const
  const advanced={project_access:'view',project_right:'advanced'} as const
  assert.equal(sheetAccess('admin',editor,false,false,'project').edit,true)
  assert.equal(sheetAccess('admin',editor,false,false,'project','view').edit,false)
  assert.equal(sheetAccess('admin',editor,false,false,'selected').read,false)
  assert.equal(sheetAccess('admin',editor,true,false,'selected').manage,true)
  assert.equal(sheetAccess('admin',editor,false,true,'selected').manage,true)
  assert.equal(sheetAccess('admin',limited,false,false,'project').read,false)
  assert.equal(sheetAccess('admin',advanced,false,false,'project').edit,false)
  assert.deepEqual(sheetAccess('admin',limited,false,false,'selected','edit'),{read:true,edit:true,manage:false,create:false})
  assert.equal(sheetAccess('admin',advanced,false,false,'project','edit').edit,true)
  assert.equal(sheetAccess('admin',{project_access:'view',project_right:'commenter'},false,false,'project','edit').edit,false)
  assert.equal(sheetAccess('view',editor,true,true,'project','edit').edit,false)
  assert.equal(sheetAccess('view',{project_access:'view'},false,false,'selected').read,false)
})

test('address, text, UTF-8, size and duplicate change validation reject malformed grids',()=>{
  for(let col=1;col<=MAX_COLS;col++)assert.deepEqual(position(address({row:MAX_ROWS,col})),{row:MAX_ROWS,col})
  assert.equal(columnName(27),'AA')
  for(const key of ['1','a1','A01','A0','A2001','BA1','AA1 ','__proto__',null])assert.equal(position(key),null)
  const value={cell:'A1',before:'',after:'中文 📅'}
  assert.deepEqual(validateChanges([value]),[value])
  for(const after of [false,12,null,'X'.repeat(4001),'\ud800','\0']){
    assert.throws(()=>validateChanges([{...value,after}]))
  }
  assert.throws(()=>validateChanges([]))
  assert.throws(()=>validateChanges([value,value]))
  assert.throws(()=>sheetName('   '))
  assert.equal(sheetName(' 台账 '),'台账')
  assert.throws(()=>newGrid({rows:1,cols:1,cells:{B1:'x'}}))
  assert.throws(()=>fromMatrix(Array.from({length:126},()=>['行'.repeat(4000)])),/1.5 MB/)
  assert.throws(()=>fromMatrix(Array.from({length:501},()=>Array(40).fill('y'))),/20000/)
})

test('independent changes merge without a lost update and a conflicting paste leaves the entire grid untouched',()=>{
  const g=fromMatrix([['a','10']])
  const action={cell:'A1',before:'a',after:'b'}
  const first=mergeChanges(g,[action]).grid
  const other={cell:'B1',before:'10',after:'12'}
  const second=mergeChanges(first,[other]).grid
  assert.deepEqual(second.cells,{A1:'b',B1:'12'})
  assert.deepEqual(mergeChanges(second,[action]).grid,second)
  const result=mergeChanges(second,[{...other,before:'12',after:'20'},{...action,after:'c'}])
  assert.deepEqual(result.conflicts,['A1'])
  assert.equal(result.grid,second)
  const blank=mergeChanges(second,[{...action,before:'b',after:''}]).grid
  assert.deepEqual(blank.cells,{B1:'12'})
  const grown=mergeChanges(blank,[{cell:'AA150',before:'',after:'20'}]).grid
  assert.equal(grown.cols,27)
  assert.equal(grown.rows,150)
  assert.equal(grown.cells.AA150,'20')
})

test('insert and remove relocate formulas and data, while append leaves all coordinates in place',()=>{
  const g=fromMatrix([['1','=A1+A2',"'=A2"],['2','=sum(a1:a2)']])
  const inserted=restructure(g,{axis:'row',mode:'insert',index:2,count:2})
  assert.equal(inserted.cells.B1,'=A1+A4')
  assert.equal(inserted.cells.B4,'=sum(A1:A4)')
  assert.equal(inserted.cells.C1,"'=A2")
  assert.equal(sheetValues(inserted)('B4'),'3')
  const removed=restructure(inserted,{axis:'col',mode:'remove',index:1,count:1})
  assert.equal(sheetValues(removed)('A1'),'#REF!')
  const appended=restructure(g,{axis:'col',mode:'append',index:1,count:2})
  assert.deepEqual(appended.cells,g.cells)
  assert.throws(()=>validateStructure({axis:'row',mode:'remove',index:1,count:g.rows},g))
  assert.throws(()=>validateStructure({axis:'row',mode:'append',index:1,count:MAX_ROWS},g))
})

test('removing range boundaries trims surviving cells in either direction without masking direct reference errors',()=>{
  const g=fromMatrix([['1','2','3','=SUM(C1:A1)'],['4','5','6','=SUM(A1:A2)'],['=A1','=SUM(B1:B2)']])
  const r=restructure(g,{axis:'row',mode:'remove',index:1,count:1})
  assert.equal(r.cells.D1,'=SUM(A1:A1)')
  assert.equal(sheetValues(r)('D1'),'4')
  assert.equal(sheetValues(r)('A2'),'#REF!')
  const c=restructure(g,{axis:'col',mode:'remove',index:2,count:2})
  assert.equal(c.cells.B1,'=SUM(A1:A1)')
  assert.equal(sheetValues(c)('B1'),'1')
  const all=restructure(g,{axis:'row',mode:'remove',index:1,count:2})
  assert.equal(sheetValues(all)('B1'),'#REF!')
})

test('Excel clipboard round trips multiline, quoted and empty cells, respects reversed selections and limits',()=>{
  const rows=[['编号','名称','备注'],['001','甲\t乙','跨\n行'],['002','"测试"','']]
  const raw=tableText(rows).replaceAll('\n','\r\n')+'\r\n'
  assert.deepEqual(parseTableText(raw),rows)
  assert.equal(pasteEdits({},b,a,[['x']]).changes.length,4)
  assert.deepEqual(pasteEdits({A1:'x'},a,a,[['x']]).changes,[])
  assert.deepEqual(pasteEdits({A1:'x'},a,a,[['']]).changes,[{cell:'A1',before:'x',after:''}])
  assert.deepEqual(rangeValues(b,a,key=>key),[['A1','B1'],['A2','B2']])
  assert.throws(()=>pasteEdits({},b,b,[Array(MAX_COLS).fill('x')]))
  assert.throws(()=>rangeValues(a,{col:52,row:2000},()=>''),/20000/)
  assert.throws(()=>parseTableText('0\t'.repeat(MAX_COLS)))
})

test('formulas use bounded numeric expressions, ranges, references, percentages and nested functions',()=>{
  const calc=sheetValues(fromMatrix([['5','10%','文字','3',''],
    ['=SUM(A1:E1)','=average(e1:a1)','=MIN(A1,C1,D1)','=Max(A1:B1)','=count(A1:E1)'],
    ['=A1*(D1+1)/2','=SUM(1，2,MAX(A1:D1),-1)','=B1+20%',"'+007",'=0.1+0.2']]))
  assert.deepEqual(rangeValues({row:2,col:1},{row:3,col:5},calc),[
    ['8.1','2.7','3','5','3'],['10','7','0.3','+007','0.3']])
  assert.equal(asNumber('1.2e2'),120)
  assert.equal(asNumber('1.2e500'),null)
  assert.equal(asNumber(''),null)
})

test('unknown operations and cycles produce cell errors without affecting other results',()=>{
  const read=sheetValues(fromMatrix([['=C1','=1/0','=A1','=AAA1','=1+','=WEBSERVICE(1)',"'=1+1",'=A1+5','=2+3']]))
  assert.deepEqual(rangeValues(a,{row:1,col:9},read)[0],['#CYCLE!','#DIV/0!','#CYCLE!','#REF!','#ERROR!','#NAME?','=1+1','#CYCLE!','5'])
  assert.equal(sheetValues(fromMatrix([['='+'1+'.repeat(200)+'1']]))('A1'),'#LIMIT!')
})

test('CSV value import keeps empty columns, leading zeros, quotes and original row offsets',()=>{
  const data=new TextEncoder().encode('\ufeff编号,,台账备注\r\n001,,"已到货,待确认"\r\n002,,=1+3').buffer
  const book=openValueBook(data,'台账.csv')
  const cells:Record<string,string>={}
  book.read(book.names[0],{rows:3,cols:3},(row,col,value)=>{cells[address({row,col})]=value})
  assert.deepEqual(cells,{A1:'编号',C1:'台账备注',A2:'001',C2:'已到货,待确认',A3:'002',C3:'=1+3'})
  assert.throws(()=>book.read(book.names[0],{rows:2,cols:3},()=>{}),/2 行/)
})

test('a direct tab link survives sign-in and reordering the initial worksheet',()=>{
  const t='22446688-abcd-4321-8abc-000000000003'
  for(const tab of [s,t]){
    const url='/projects/'+p+'?sheet='+s+'&tab='+tab
    assert.equal(sheetPath(p,s,tab),url)
    assert.equal(sheetLoginTarget(new URLSearchParams({project:p,sheet:s,tab}),p),url)
  }
  assert.equal(sheetPath(p,s,'//other'),sheetPath(p,s))
  assert.equal(sheetPath(p,'all',t),sheetPath(p,'all'))
  for(const bad of ['','*',"a'",'a/b','[1]','a:b','a?b','history','A'.repeat(32)])
    assert.throws(()=>tabName(bad))
  assert.equal(tabName('  到货情况（周）  '),'到货情况（周）')
})

test('shared column labels and allowed styles are independent from data and reject unsafe values',()=>{
  const size={rows:10,cols:5},cells={A1:'设备'}
  const fmt=normalizeFormat({labels:{1:'  名称 ',3:' '},widths:{2:150},heights:{2:52},
    styles:{A1:{bold:true,italic:false,fill:'#FfEE44',size:13,border:15},C3:{number:'general'}}},size,cells)
  assert.deepEqual(cells,{A1:'设备'})
  assert.deepEqual(fmt.labels,{1:'名称'})
  assert.deepEqual(fmt.styles,{A1:{bold:true,fill:'#ffee44',border:15}})
  assert.deepEqual(normalizeFormat(fmt,size,cells),fmt)
  for(const bad of [{labels:{6:'x'}},{labels:{1:'x\nb'}},{labels:{2:'a'.repeat(65)}},{labels:{'02':'x'}},
    {widths:{1:541}},{heights:{3:4}},{styles:{F1:{bold:true}}},{styles:{A0:{bold:true}}},{url:'x'},
    ...[{color:'url(x)'},{bold:'true'},{css:'display:none'},{size:99},{align:'float'},{border:16},{number:'__proto__'}].map(s=>({styles:{A1:s}}))])
    assert.throws(()=>normalizeFormat(bad,size,cells))
})

test('merging expands the selection to complete rectangles, keeps content visible and blocks covered writes',()=>{
  const left={top:1,left:1,bottom:2,right:3},right={top:2,left:4,bottom:4,right:4}
  const grid={rows:10,cols:10},cells={A1:'项目',D2:'完成日期'}
  const fmt=normalizeFormat({merges:[right,left]},grid,cells)
  assert.deepEqual(mergeIndex(fmt.merges).get('B2'),left)
  assert.deepEqual(expandSelection({top:2,left:2,bottom:2,right:4},fmt.merges),{top:1,left:1,bottom:4,right:4})
  assert.doesNotThrow(()=>checkMergedWrite(fmt,['A1','D2','A3']))
  assert.throws(()=>checkMergedWrite(fmt,['A1','B1']))
  assert.throws(()=>normalizeFormat(fmt,grid,{...cells,C2:'禁止覆盖'}))
  for(const merges of [[left,left],[{...right,top:4}],[{...left,top:0}],[{...left,right:11}]])
    assert.throws(()=>normalizeFormat({merges},grid,cells))
  assert.deepEqual(toggleMerge(fmt,left).merges,[right])
  assert.deepEqual(withBorders(fmt,left,'outside').styles.A1,{border:15})
  assert.deepEqual(withBorders(emptyFormat(),left,'outside').styles.C1,{border:3})
  assert.deepEqual(styleSelection(fmt,left,()=>({bold:true})).styles.B2,{bold:true})
  assert.deepEqual(fmt.styles,{})
})

test('insert and removal shift labels, sizes, merges and cell styles together',()=>{
  const grid={rows:5,cols:5}
  const fmt=normalizeFormat({labels:{1:'设备',3:'日期'},widths:{3:154},heights:{1:64,4:44},
    styles:{C2:{number:'date'}},merges:[{top:1,left:1,bottom:2,right:3}]},grid,{})
  const grown=restructureFormat(fmt,{mode:'insert',index:2,count:2,axis:'col'})
  assert.deepEqual(grown.labels,{1:'设备',5:'日期'})
  assert.deepEqual(grown.widths,{5:154})
  assert.deepEqual(grown.styles,{E2:{number:'date'}})
  assert.equal(grown.merges[0].right,5)
  assert.deepEqual(restructureFormat(grown,{mode:'remove',index:2,count:2,axis:'col'}),fmt)
  const shrunk=restructureFormat(fmt,{mode:'remove',index:1,count:2,axis:'row'})
  assert.deepEqual(shrunk.merges,[])
  assert.deepEqual(shrunk.heights,{2:44})
  assert.deepEqual(shrunk.styles,{})
  assert.deepEqual(shrunk.labels,fmt.labels)
})

test('relative references follow a paste, text formatting prevents calculation, and numeric formatting keeps raw values',()=>{
  assert.equal(translateFormula('=SUM(A2:C2)*B1',2,1),'=SUM(B4:D4)*C3')
  assert.equal(translateFormula('=A1+AZ2000',-1,1),'=#REF!+#REF!')
  assert.equal(translateFormula('A1+B2',2,3),'A1+B2')
  const grid={rows:20,cols:20,cells:{A1:'=1+1',B1:'0.25',C1:'=SUM(A1:B1)'}}
  const format=normalizeFormat({styles:{A1:{number:'text'}}},grid,grid.cells)
  const value=sheetValues({...grid,format})
  assert.equal(value('A1'),'=1+1')
  assert.equal(value('C1'),'0.25')
  assert.equal(formattedValue(value('C1'),'percent'),'25%')
  assert.equal(formattedValue('60','date'),'1900-02-29')
  assert.equal(formattedValue('61','date'),'1900-03-01')
  assert.equal(formattedValue('1234.5','currency'),'¥1,234.50')
  assert.equal(grid.cells.C1,'=SUM(A1:B1)')
})

test('absolute and mixed references lock only during copying and follow structure changes',()=>{
  const formula='=SUM($A$1:B$2)+$C3+D4'
  assert.equal(translateFormula(formula,2,3),'=SUM($A$1:E$2)+$C5+G6')
  const grid={rows:10,cols:6,cells:{A1:'1',B1:'2',A2:'3',B2:'4',C3:'6',D4:'7',E1:formula,F1:'=A1'}}
  assert.equal(sheetValues(grid)('E1'),'23')
  const format=normalizeFormat({styles:{F1:{number:'text'}}},grid,grid.cells)
  const next=restructure({...grid,format},{axis:'row',mode:'insert',index:1,count:1})
  assert.equal(next.cells.E2,'=SUM($A$2:B$3)+$C4+D5')
  assert.equal(next.cells.F2,'=A1')
})

test('a fill handle repeats cells in either direction without writing source or merged cells',()=>{
  const source={top:2,left:2,bottom:3,right:2}
  const grid={rows:8,cols:6,cells:{A1:'1',B2:'=$A2+B$1',B3:'计划',B4:'未填'}}
  assert.equal(extension(source,{row:3,col:2}),null)
  assert.deepEqual(fillEdits(grid,source,extension(source,{row:5,col:2})!),[
    {cell:'B4',before:'未填',after:'=$A4+B$1'},{cell:'B5',before:'',after:'计划'},
  ])
  assert.equal(fillEdits(grid,source,extension(source,{row:1,col:2})!)[0].after,'计划')
  const right=extension(source,{row:2,col:3})!
  assert.equal(fillEdits(grid,source,right)[0].after,'=$A2+C$1')
  const format=normalizeFormat({merges:[{top:2,left:3,bottom:3,right:3}]},grid,grid.cells)
  assert.throws(()=>fillEdits({...grid,format},source,right))
  assert.equal(grid.cells.B4,'未填')
})
