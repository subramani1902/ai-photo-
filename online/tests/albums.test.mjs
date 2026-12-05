import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { albumDate, decodeAlbumDocument, findAlbums, loadPublicAlbums } from "../albums-content.mjs";
import { createPageCache, fitBook, pageWindow, validateFlipbook } from "../flipbook-core.mjs";

const example={id:"a".repeat(32),title:"Wedding album",event_name:"Test celebration",category:"wedding",event_date:"2026-12-01",description:"Traditions",has_cover:false};
const documentFor=albums=>({fields:{schema_version:{integerValue:"2"},revision:{integerValue:"2"},updated_at:{timestampValue:"2026-12-05T00:00:00Z"},albums:{arrayValue:{values:albums.map(album=>({mapValue:{fields:Object.fromEntries(Object.entries(album).map(([key,value])=>[key,typeof value==="boolean"?{booleanValue:value}:{stringValue:value}]))}}))}}}});

test("only approved showcase metadata can be decoded; customer names, credentials and drafts are rejected",()=>{
  assert.deepEqual(decodeAlbumDocument(documentFor([example])),[example]);
  assert.deepEqual(decodeAlbumDocument(documentFor([])),[]);
  for(const extra of [{customer_names:"Private couple"},{password_hash:"secret"},{share_token:"secret"},{album_url:"https://other.example"}])assert.throws(()=>decodeAlbumDocument(documentFor([{...example,...extra}])));
  assert.throws(()=>decodeAlbumDocument(documentFor([example,example])));
  assert.throws(()=>decodeAlbumDocument({fields:{...documentFor([]).fields,draft:{stringValue:"private"}}}));
});
test("many events can be searched in Tamil or English and sorted without mutating the collection",()=>{
  const evening={...example,id:"b".repeat(32),title:"Evening reception",category:"reception",event_date:"2026-12-02"}, tamil={...example,id:"c".repeat(32),title:"தமிழ் திருமணம்"};
  const source=[example,evening,tamil];assert.equal(findAlbums(source)[0].id,evening.id);assert.deepEqual(findAlbums(source,{query:"  evening ",category:"reception"}),[evening]);assert.deepEqual(findAlbums(source,{query:"தமிழ்"}),[tamil]);assert.equal(source[0],example);assert.match(albumDate(example.event_date),/December/);
});
test("the public collection uses one fresh exact-document read and surfaces access errors",async()=>{
  let observed;await loadPublicAlbums({projectId:"demo-studio",request:async(url,options)=>{observed={url,options};return{ok:true,json:async()=>documentFor([])};}});
  assert.ok(observed.url.endsWith("/documents/website_public/albums"));assert.equal(observed.options.cache,"no-store");assert.equal(observed.options.headers,undefined);
  await assert.rejects(loadPublicAlbums({projectId:"demo-studio",request:async()=>({ok:false})}));
});
test("desktop and mobile book dimensions retain page proportions and explicit layouts",()=>{
  for(const mode of ["auto","single","double"])for(const width of [390,1280]){const fit=fitBook({width,height:600,pageWidth:5400,pageHeight:3600,mode});assert.ok(Math.abs(fit.width/fit.height-1.5)<.02);assert.equal(fit.double,mode==="double"||(mode==="auto"&&width>=740));assert.ok(fit.width*(fit.double?2:1)<=width);}
});
test("only nearby previews load; object URLs are bounded and old pages are released",async()=>{
  const loaded=[],revoked=[];const cache=createPageCache(async(id,variant)=>{loaded.push([id,variant]);return{id};},{maximum:8,urls:{createObjectURL:blob=>"blob:"+blob.id,revokeObjectURL:url=>revoked.push(url)}});
  const neighbourhood=pageWindow(0,500);assert.ok(neighbourhood.length<=8);for(const id of neighbourhood)await cache.get(String(id),"preview");await cache.get("0","preview");assert.equal(loaded.length,neighbourhood.length);
  const next=new Set(pageWindow(100,500).map(String));cache.retain(next);for(const id of next)await cache.get(id,"preview");assert.ok(cache.size<=8);assert.ok(loaded.length<20);assert.ok(revoked.length>0);cache.clear();assert.equal(cache.size,0);
});
test("customer manifests contain scoped page IDs, valid dimensions and a short-lived album session",()=>{
  const manifest={session:"a1.test.signature",album:{...example,display_mode:"auto",allow_download:false,pages:[{id:"b".repeat(32),width:5400,height:3600}],cover:null}};
  assert.equal(validateFlipbook(manifest),manifest.album);assert.throws(()=>validateFlipbook({...manifest,album:{...manifest.album,pages:[{id:"../original",width:10,height:10}]}}));assert.throws(()=>validateFlipbook({...manifest,session:"firebase-id-token"}));
});
test("flipbook and PDF libraries are served locally with pinned versions and license notices",async()=>{
  const manifest=JSON.parse(await readFile(new URL("../vendor/album-vendor.json",import.meta.url),"utf8"));assert.deepEqual(manifest.libraries,{"page-flip":"2.0.7","pdfjs-dist":"6.5.438"});assert.ok(manifest.files.includes("vendor/page-flip/LICENSE"));assert.ok(manifest.files.includes("vendor/pdfjs/LICENSE"));
  const page=await readFile(new URL("../album.html",import.meta.url),"utf8");assert.match(page,/\/vendor\/page-flip\/page-flip.browser.js/);assert.doesNotMatch(page,/<iframe|unpkg|jsdelivr|fliphtml5/i);
});
