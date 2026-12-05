import {connect,body} from './client.mjs';
import assert from 'node:assert/strict';
const s=await connect(); let id;
const call=s.call;
const result=async(name,args)=>{const x=body(await call(name,args));return x.result??x;};
const ref=id=>({$type:'reference',items:[{form:'identifier',class:'layer',value:id}]});
try{
  await call('photoshop_create_document',{width:120,height:80,resolution:144,colorMode:'RGB'});
  id=body(await call('photoshop_get_state',{document_id:null})).document.id;
  await call('photoshop_execute_script',{document_id:id,code:"var d=app.activeDocument;var c=new SolidColor();c.rgb.red=110;c.rgb.green=145;c.rgb.blue=170;d.selection.selectAll();d.selection.fill(c);d.selection.deselect();d.activeLayer.name='source';return true;"});
  const original=await result('photoshop_inspect_document',{document_id:id});
  const lid=original.active_layer_id;
  await result('photoshop_set_layer_properties_by_id',{document_id:id,layer_id:lid,visible:false});
  await result('photoshop_select_layer_by_id',{document_id:id,layer_id:lid});
  let info=await result('photoshop_inspect_document',{document_id:id});
  assert.equal(info.layers.find(l=>l.id===lid).visible,false);
  console.log('PASS hidden layer selection visibility preservation');
  await result('photoshop_set_layer_properties_by_id',{document_id:id,layer_id:lid,visible:true,opacity:100});
  for(const depth of [8,16]){
    if(depth===16)await call('photoshop_execute_script',{document_id:id,code:'app.activeDocument.bitsPerChannel=BitsPerChannelType.SIXTEEN;return true;'});
    const db=await result('photoshop_recipe_dodge_burn',{document_id:id,blend_mode:'overlay'});
    assert.match(db.blend_mode,/OVERLAY/);
    console.log('PASS '+depth+'bit neutral gray layer');
    await call('photoshop_undo',{document_id:id,steps:1});
  }
  await result('photoshop_select_layer_by_id',{document_id:id,layer_id:lid});
  const portrait=await result('photoshop_recipe_enhance_portrait',{document_id:id,intensity:'low'});
  assert.equal(portrait.source_layer_id,lid);
  assert.equal(portrait.group.children.length,3);
  console.log('PASS source-preserving 16bit portrait setup');
}finally{if(id)await call('photoshop_close_document',{document_id:id,save:false});await s.close();}
