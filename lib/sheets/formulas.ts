import { address, bounds, isInside, position, referenceText, type GridData } from './model'
import type { CellStyle } from './format'

// Only a small numeric grammar is accepted. Never run a string as JavaScript,
// load external workbooks or pass untrusted expressions to a spreadsheet engine.
const numeric=/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?%?$/
export function asNumber(text:string):number|null {
  const s=text.trim()
  if(!numeric.test(s))return null
  const value=s.endsWith('%')?Number(s.slice(0,-1))/100:Number(s)
  return Number.isFinite(value)?value:null
}
function fail(code:string):never { throw new Error(code) }
function finite(n:number){return Number.isFinite(n)?n:fail('#NUM!')}
const functions=['SUM','COUNT','AVERAGE','MIN','MAX']

function evaluate(formula:string,lookup:(cell:string)=>number|null,work:()=>void) {
  const source=formula.slice(1).toUpperCase()
  if(source.includes('#REF!'))fail('#REF!')
  const tokens=source.match(/\$?[A-Z]{1,2}\$?[1-9]\d*\b|[A-Z]+\d*|(?:\d+\.?\d*|\.\d+)(?:E[+-]?\d+)?%?|\S/g)?.map(t=>/^\$?[A-Z]{1,2}\$?[1-9]\d*$/.test(t)?t.replaceAll('$',''):t)??[]
  if(tokens.length>256)fail('#LIMIT!')
  let i=0
  const eat=(token:string)=>tokens[i]===token?(i++,true):false
  function atom():number {
    work()
    if(eat('+'))return atom()
    if(eat('-'))return -atom()
    if(eat('(')){
      const result=expression()
      if(!eat(')'))fail('#ERROR!')
      return result
    }
    const token=tokens[i++]
    if(!token)fail('#ERROR!')
    const n=asNumber(token)
    if(n!==null)return n
    if(/^[A-Z]+\d+$/.test(token))return lookup(token)??0
    if(!functions.includes(token))fail('#NAME?')
    if(!eat('('))fail('#ERROR!')
    let total=0,count=0,min=Infinity,max=-Infinity
    function add(value:number|null){
      if(value===null)return
      total+=value;count++;min=Math.min(min,value);max=Math.max(max,value)
    }
    do{
      if(tokens[i+1]===':'){
        const a=position(tokens[i]),b=position(tokens[i+2])
        if(!a||!b)fail('#REF!')
        i+=3
        const {top,left,bottom,right}=bounds(a,b)
        for(let row=top;row<=bottom;row++)for(let col=left;col<=right;col++)add(lookup(address({row,col})))
      }else if(position(tokens[i])&&[',','，',')'].includes(tokens[i+1]))add(lookup(tokens[i++]))
      else add(expression())
    }while(eat(',')||eat('，'))
    if(!eat(')'))fail('#ERROR!')
    if(token==='COUNT')return count
    if(token==='AVERAGE')return count?total/count:fail('#DIV/0!')
    if(token==='MIN')return count?min:0
    if(token==='MAX')return count?max:0
    return total
  }
  function product(){
    let value=atom()
    while(i<tokens.length){
      if(eat('*'))value=finite(value*atom())
      else if(eat('/')){const divisor=atom();if(!divisor)fail('#DIV/0!');value=finite(value/divisor)}
      else break
    }
    return value
  }
  function expression(){
    let value=product()
    while(i<tokens.length){
      if(eat('+'))value+=product()
      else if(eat('-'))value-=product()
      else break
    }
    return finite(value)
  }
  const value=expression()
  return i===tokens.length?finite(value):fail('#ERROR!')
}

export function sheetValues(grid:GridData) {
  const cache=new Map<string,number|string>(), visiting=new Set<string>()
  let remaining=500000
  const work=()=>{if(--remaining<0)fail('#LIMIT!')}
  function lookup(key:string):number|null{
    work()
    const p=position(key)
    if(!p||!isInside(p,grid))fail('#REF!')
    const text=grid.cells[key]??''
    if(grid.format?.styles[key]?.number==='text')return null
    if(!text.startsWith('='))return asNumber(text)
    const known=cache.get(key)
    if(known!==undefined)return typeof known==='number'?known:fail(known)
    if(visiting.has(key))fail('#CYCLE!')
    if(visiting.size>=48)fail('#LIMIT!')
    visiting.add(key)
    try{
      const n=evaluate(text,lookup,work)
      cache.set(key,n)
      return n
    }catch(e){
      const code=e instanceof Error&&e.message.startsWith('#')?e.message:'#ERROR!'
      cache.set(key,code)
      return fail(code)
    }finally{visiting.delete(key)}
  }
  // Make the bounded work budget independent of scroll order.
  for(const key of Object.keys(grid.cells).sort()){
    if(grid.format?.styles[key]?.number!=='text'&&(grid.cells[key]??'').startsWith('=')){
      try{lookup(key)}catch{if(!cache.has(key))cache.set(key,'#LIMIT!')}
    }
  }
  return (key:string)=>{
    const result=cache.get(key)
    if(typeof result==='number')return String(Number(result.toPrecision(13)))
    if(result!==undefined)return result
    const value=grid.cells[key]??''
    return value.startsWith("'")?value.slice(1):value
  }
}

const decimal=new Intl.NumberFormat('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2})
const integer=new Intl.NumberFormat('zh-CN',{maximumFractionDigits:0})
const percent=new Intl.NumberFormat('zh-CN',{style:'percent',maximumFractionDigits:2})
export function formattedValue(value:string,kind:CellStyle['number']){
  if(!kind||kind==='general'||kind==='text')return value
  const n=asNumber(value)
  if(n===null)return value
  if(kind==='percent')return percent.format(n)
  if(kind==='currency')return '¥'+decimal.format(n)
  if(kind==='number')return decimal.format(n)
  if(kind==='integer')return integer.format(n)
  if(kind==='date'&&n>=1&&n<2958466){
    const day=Math.floor(n)
    if(day===60)return '1900-02-29'
    return new Date(Date.UTC(1899,11,day<60?31:30)+day*86400000).toISOString().slice(0,10)
  }
  return value
}

// Relative references are translated only when copying formulas within a sheet.
export function translateFormula(text:string,rows:number,cols:number){
  if(!text.startsWith('=')||(!rows&&!cols))return text
  return text.replace(/(?<![\w$])\$?[A-Z]{1,2}\$?[1-9]\d{0,3}\b/gi,raw=>{
    const p=position(raw.toUpperCase().replaceAll('$',''))
    if(!p)return '#REF!'
    if(!raw.startsWith('$'))p.col+=cols
    if(!/\$\d/.test(raw))p.row+=rows
    return referenceText(p,raw)
  })
}
