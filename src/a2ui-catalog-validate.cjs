'use strict';

// Validator for the deliberately small, local catalog schema. This is not a
// general-purpose JSON Schema implementation and must fail on unknown keywords.
const {getCatalog,CATALOG_ID,DYNAMIC_CATALOG_ID,CHOICE_CATALOG_ID,FORM_CATALOG_ID,LEGACY_CATALOG_ID}=require('./a2ui-catalog.cjs');
const catalogs=new Map([CATALOG_ID,CHOICE_CATALOG_ID,FORM_CATALOG_ID,LEGACY_CATALOG_ID].map(id=>[id,getCatalog(id)]));
const dynamicCatalog=getCatalog(DYNAMIC_CATALOG_ID,{allowDynamic:true});
const allowed=new Set(['type','properties','required','additionalProperties','anyOf','const','enum','minLength','maxLength','pattern','maxItems','items','maxProperties']);
function conforms(schema,value,depth=0){
 if(depth>32||!schema||typeof schema!=='object'||Array.isArray(schema))return false;
 if(Object.keys(schema).some(key=>!allowed.has(key)))return false;
 if(schema.anyOf&&!schema.anyOf.some(item=>conforms(item,value,depth+1)))return false;
 if(Object.hasOwn(schema,'const')&&value!==schema.const)return false;
 if(schema.enum&&!schema.enum.includes(value))return false;
 if(schema.type){
  const actual=value===null?'null':Array.isArray(value)?'array':typeof value;
  if(actual!==schema.type||actual==='number'&&!Number.isFinite(value))return false;
 }
 if(typeof value==='string'){
  const n=Array.from(value).length;
  if(schema.minLength!==undefined&&n<schema.minLength||schema.maxLength!==undefined&&n>schema.maxLength)return false;
  if(schema.pattern&&!new RegExp(schema.pattern,'u').test(value))return false;
 }
 if(Array.isArray(value)){
  if(schema.maxItems!==undefined&&value.length>schema.maxItems)return false;
  if(schema.items&&value.some(item=>!conforms(schema.items,item,depth+1)))return false;
 }
 if(value&&typeof value==='object'&&!Array.isArray(value)){
  const keys=Object.keys(value),props=schema.properties||{};
  if(schema.maxProperties!==undefined&&keys.length>schema.maxProperties)return false;
  if(schema.required?.some(key=>!Object.hasOwn(value,key)))return false;
  for(const key of keys){
   if(Object.hasOwn(props,key)){if(!conforms(props[key],value[key],depth+1))return false;}
   else if(schema.additionalProperties===false)return false;
   else if(schema.additionalProperties&&typeof schema.additionalProperties==='object'&&!conforms(schema.additionalProperties,value[key],depth+1))return false;
  }
 }
 return true;
}
function validateComponent(component,catalogId=CATALOG_ID,{allowDynamic=false}={}){
 const catalog=allowDynamic&&catalogId===DYNAMIC_CATALOG_ID?dynamicCatalog:catalogs.get(catalogId);if(!catalog)return false;
 if(!component||typeof component!=='object'||Array.isArray(component)||typeof component.component!=='string'||!Object.hasOwn(catalog.components,component.component))return false;
 return conforms(catalog.components[component.component],component);
}
module.exports={validateComponent};
