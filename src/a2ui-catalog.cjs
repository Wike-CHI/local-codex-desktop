'use strict';

// Versioned identifier for this deliberately narrow, static subset.  This
// Existing journals remain bound to their original catalog.
const LEGACY_CATALOG_ID='urn:uuid:940ae6a4-9cbe-4ca1-b5c2-8a65545b3d94';
const FORM_CATALOG_ID='urn:uuid:03c99954-41a8-4efd-b09b-6177a57fe526';
const CHOICE_CATALOG_ID='urn:uuid:22d77118-d4fd-465d-9e8a-16c030d2433e';
const CATALOG_ID='urn:uuid:c7ff0f7f-113d-4a31-8690-77c801aef63b';
const DYNAMIC_CATALOG_ID='urn:uuid:374ba730-01f4-4c1c-9fb2-b108f0bca021';
// The outbound validator forbids empty path segments and prototype keys;
// only JSON Pointer's ~0 and ~1 escape sequences are valid.
const absolutePath={type:'object',properties:{'@path':{type:'string',pattern:'^/(?!(?:[^/]+/)*(?:__proto__|prototype|constructor)(?:/|$))(?:[^/~]|~[01])+(?:/(?:[^/~]|~[01])+)*$',maxLength:1024}},required:['@path'],additionalProperties:false};
const textValue={anyOf:[{type:'string',maxLength:2048},absolutePath]};
const component=(kind,properties,required)=>({type:'object',properties:{id:{type:'string',minLength:1,maxLength:256},component:{const:kind},...properties},required:['id','component',...required],additionalProperties:false});
const child={type:'string',minLength:1,maxLength:256};
const event={type:'object',properties:{name:{type:'string',minLength:1,maxLength:256},context:{type:'object',maxProperties:32,additionalProperties:{anyOf:[{type:'string',maxLength:2048},{type:'number'},{type:'boolean'},{type:'null'},absolutePath]}}},required:['name'],additionalProperties:false};
const legacyCatalog={$schema:'https://json-schema.org/draft/2020-12/schema',$id:LEGACY_CATALOG_ID,protocolVersion:'1.0',catalogId:LEGACY_CATALOG_ID,title:'Local Codex static form subset',description:'Static form components only; absolute path bindings, no validation functions or dynamic layouts.',components:{
 Text:component('Text',{text:textValue},['text']),
 Column:component('Column',{children:{type:'array',maxItems:100,items:child}},['children']),
 Row:component('Row',{children:{type:'array',maxItems:100,items:child}},['children']),
 Card:component('Card',{child},['child']),
 Button:component('Button',{child,action:{type:'object',properties:{event},required:['event'],additionalProperties:false}},['child','action']),
 TextField:component('TextField',{label:textValue,placeholder:textValue,value:absolutePath,variant:{enum:['shortText','longText','obscured']}},['value']),
 CheckBox:component('CheckBox',{label:textValue,value:absolutePath},['value'])
},functions:{}};
const formCatalog=structuredClone(legacyCatalog);formCatalog.$id=FORM_CATALOG_ID;formCatalog.catalogId=FORM_CATALOG_ID;
formCatalog.components.Slider=component('Slider',{label:textValue,value:absolutePath,min:{type:'number'},max:{type:'number'},steps:{type:'number'}},['value']);
formCatalog.components.DateTimeInput=component('DateTimeInput',{label:textValue,value:absolutePath,enableDate:{type:'boolean'},enableTime:{type:'boolean'}},['value']);
const choiceCatalog=structuredClone(formCatalog);choiceCatalog.$id=CHOICE_CATALOG_ID;choiceCatalog.catalogId=CHOICE_CATALOG_ID;
choiceCatalog.components.ChoicePicker=component('ChoicePicker',{label:textValue,value:absolutePath,variant:{enum:['singleSelection','multipleSelection']},filterable:{type:'boolean'},options:{type:'array',maxItems:100,items:{type:'object',properties:{value:{type:'string',maxLength:2048},label:textValue},required:['value','label'],additionalProperties:false}}},['value','options']);
const catalog=structuredClone(choiceCatalog);catalog.$id=CATALOG_ID;catalog.catalogId=CATALOG_ID;
catalog.components.List=component('List',{children:{type:'array',maxItems:100,items:child}},['children']);
catalog.components.Icon=component('Icon',{name:textValue},['name']);
catalog.components.Divider=component('Divider',{},[]);
catalog.components.Image=component('Image',{url:{anyOf:[{type:'string',maxLength:131072,pattern:'^data:image/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$'},absolutePath]},description:textValue},['url']);
// Not advertised or accepted by production until the instance and recovery
// paths are reviewed. This schema is reachable only through the explicit gate.
const scopedPath={type:'object',properties:{'@path':{type:'string',maxLength:1024,pattern:'^(?:|/|/?(?!(?:[^/]+/)*(?:__proto__|prototype|constructor)(?:/|$))(?:[^/~]|~[01])+(?:/(?:[^/~]|~[01])+)*)$'}},required:['@path'],additionalProperties:false};
const scopedText={anyOf:[{type:'string',maxLength:2048},scopedPath]};
const dynamicCatalog=structuredClone(catalog);dynamicCatalog.$id=DYNAMIC_CATALOG_ID;dynamicCatalog.catalogId=DYNAMIC_CATALOG_ID;
for(const kind of ['List','Column','Row'])dynamicCatalog.components[kind].properties.children={anyOf:[{type:'array',maxItems:100,items:child},{type:'object',properties:{path:scopedPath.properties['@path'],componentId:child},required:['path','componentId'],additionalProperties:false}]};
for(const kind of ['TextField','CheckBox','Slider','DateTimeInput','ChoicePicker']){dynamicCatalog.components[kind].properties.value=scopedPath;if(dynamicCatalog.components[kind].properties.label)dynamicCatalog.components[kind].properties.label=scopedText;}
dynamicCatalog.components.Text.properties.text=scopedText;dynamicCatalog.components.Icon.properties.name=scopedText;
dynamicCatalog.components.Image.properties.url.anyOf[1]=scopedPath;dynamicCatalog.components.Image.properties.description=scopedText;
dynamicCatalog.components.ChoicePicker.properties.options.items.properties.label=scopedText;
dynamicCatalog.components.Button.properties.action.properties.event.properties.context.additionalProperties.anyOf[4]=scopedPath;
dynamicCatalog.components.Button.properties.action.properties.event.properties.userMessage=scopedText;
// Return an independent copy so caller changes cannot alter subsequent offers.
function getCatalog(id=CATALOG_ID,{allowDynamic=false}={}){if(allowDynamic&&id===DYNAMIC_CATALOG_ID)return structuredClone(dynamicCatalog);if(id===CATALOG_ID)return structuredClone(catalog);if(id===CHOICE_CATALOG_ID)return structuredClone(choiceCatalog);if(id===FORM_CATALOG_ID)return structuredClone(formCatalog);if(id===LEGACY_CATALOG_ID)return structuredClone(legacyCatalog);throw Error('未知 A2UI 目录');}
function isCatalog(id,{allowDynamic=false}={}){return allowDynamic&&id===DYNAMIC_CATALOG_ID||id===CATALOG_ID||id===CHOICE_CATALOG_ID||id===FORM_CATALOG_ID||id===LEGACY_CATALOG_ID;}
module.exports={CATALOG_ID,DYNAMIC_CATALOG_ID,CHOICE_CATALOG_ID,FORM_CATALOG_ID,LEGACY_CATALOG_ID,getCatalog,isCatalog};
