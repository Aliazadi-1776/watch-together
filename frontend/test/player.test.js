import assert from 'node:assert/strict';
import { test } from 'node:test';
import { playerKey } from '../src/player-keys.js';
import { digits, subtitleSeed, rankTitles, rankReleases, titleSearch } from '../src/subtitle-match.js';

test('Persian layout and physical player keys, including modifiers and repeats', () => {
  const event = { target: {}, code: 'KeyF', key: 'ب' };
  assert.equal(playerKey(event), 'F');
  assert.equal(playerKey({ ...event, code: 'Digit5', key: '۵' }), '5');
  for (const flag of ['altKey','ctrlKey','metaKey','shiftKey','repeat','defaultPrevented','isComposing']) {
    assert.equal(playerKey({ ...event, [flag]: true }), undefined);
  }
  assert.equal(playerKey({ target: {}, code: 'Slash', key: '؟', shiftKey: true }), '?');
  assert.equal(playerKey({ target: {}, key: 'ArrowRight', repeat: true }), 'ArrowRight');
});

test('typing, buttons, dialogs and sliders keep their native keys', () => {
  const hit = (key, target) => playerKey({ target, key });
  assert.equal(hit('k', { isContentEditable: true }), undefined);
  for (const selector of ['dialog','textarea','select','input','[role="textbox"]','[role="combobox"]']) {
    assert.equal(hit('s', { closest: list => list.includes(selector) }), undefined);
  }
  assert.equal(hit(' ', { closest: list => list.includes('button') }), undefined);
  const range = { type: 'range', closest: list => list === '.player-controls' };
  assert.equal(hit('ArrowUp', range), undefined);
  assert.equal(hit('f', range), 'F');
  assert.equal(hit(' ', {}), 'Space');
});

test('clean release names, preserve movie titles and read episode data', () => {
  assert.equal(digits('۰۱٢٣٤۵۶۷۸۹'), '0123456789');
  assert.deepEqual(subtitleSeed({title:'The.Last.of.Us.S02E01.1080p.WEB-DL.x264.mkv'}),
    {query:'The Last of Us',series:true,season:'2',episode:'1',year:''});
  assert.deepEqual(subtitleSeed({title:'فیلم اتاق',url:'https://example.org/video/Dune.2021.1080p.BluRay.mp4?token=do-not-send'}),
    {query:'Dune',series:false,season:'1',episode:'1',year:'2021'});
  assert.equal(subtitleSeed({title:'1917.1080p.BluRay.mp4'}).query,'1917');
  assert.equal(subtitleSeed({title:'Dune.720x480.mkv'}).series,false);
  assert.equal(subtitleSeed({title:'Lost.2x03.mkv'}).episode,'3');
  assert.equal(subtitleSeed({title:'تست فصل ۲ قسمت ۴'}).episode,'4');
  assert.equal(subtitleSeed({title:'فیلم اتاق',url:'https://example.org/play/playlist.m3u8?token=hidden'}).query,'');
  assert.equal(subtitleSeed({title:'https://example.org/download?token=hidden'}).query,'');
  assert.deepEqual(subtitleSeed({title:'عنوان قسمت',details:{subtitleTitle:'Original',episode:{season:0,episode:7},year:2015}}),
    {query:'Original',series:true,season:'0',episode:'7',year:'2015'});
});

test('disambiguate the year, aliases, duplicates, and preserve season-specific results', () => {
  assert.equal(titleSearch('Dune','2021'),'Dune 2021');
  assert.equal(titleSearch('Dune ۲۰۲۱','2021'),'Dune 2021');
  assert.equal(titleSearch('A'.repeat(98),'2021').length,98);
  const rows = [
    {slug:'dune',title:'Dune (1984)'},{slug:'dune-world',title:'Dune World (2021)'},
    {slug:'dune-2021',title:'Dune: Part One (2021)'},{slug:'dune',title:'Dune (1984)'}
  ];
  assert.deepEqual(rankTitles(rows,'Dune','2021',false).map(row => row.slug),['dune-2021','dune','dune-world']);
  const series = [{slug:'abc-season-2',title:'ABC - Season 2 (2011)'},{slug:'abc',title:'ABC (2010)'}];
  assert.deepEqual(rankTitles(series,'ABC','2010',true),series);
});

test('prefer matching episodes and release formats, preserving alternatives', () => {
  const rows = [{match:'season',label:'Full 1080p.WEB-DL'},{match:'episode',label:'720p.BluRay'},{match:'episode',label:'1080p.WEB-DL'}];
  assert.deepEqual(rankReleases(rows,'Test.1080p.WEB-DL.mkv'),[rows[2],rows[1],rows[0]]);
});

import { needsConversion, rankedSources } from '../src/playback-route.js';
test('prefer a compatible copy, keep every explicit choice and ignore signed query text', () => {
  const origin='https://example.org';
  const choices=[
    {label:'1080p · HEVC',url:origin+'/test.x265.mkv'},
    {label:'720p',url:origin+'/test.mkv'},
    {label:'720p',url:origin+'/watch/api/media/ccloud/id.ticket.mkv'},
    {label:'1080p',url:origin+'/movie.mp4?token=HEVC'}
  ];
  assert.deepEqual(rankedSources(choices,origin),[choices[3],choices[2],choices[1],choices[0]]);
  const online={mode:'online',format:'mkv',title:'Silicon Valley'};
  assert.equal(needsConversion({...online,url:choices[2].url},()=>true,origin),true);
  assert.equal(needsConversion({...online,url:choices[0].url},()=>true),true);
  assert.equal(needsConversion({...online,url:choices[1].url},()=>true),false);
  assert.equal(needsConversion({...online,url:choices[3].url,format:'mp4'},()=>false),false);
  assert.equal(needsConversion({...online,url:origin+'/a.HEVC.mp4',format:'mp4'},()=>false),true);
  assert.equal(needsConversion({...online,url:choices[0].url,mode:'local'},()=>false),false);
});
test('Silicon Valley returns the correct series, not the similarly named documentaries', () => {
  const list=[
    {title:'Silicon Valley: The Untold Story - First Season (2018)',slug:'silicon-valley-the-untold-story'},
    {title:'Silicon Valley - First Season (2014)',slug:'silicon-valley-first-season'},
    {title:'Secrets of Silicon Valley - First Season (2017)',slug:'secrets-of-silicon-valley'}
  ];
  assert.deepEqual(rankTitles(list,'Silicon Valley','',true),[list[1]]);
  assert.deepEqual(rankTitles(list,'partial name','',true),list);
  const seed=subtitleSeed({title:'Silicon Valley',url:'https://example.org/Silicon.Valley_S02E04.720p.mkv?token=test'});
  assert.equal(seed.season,'2');
  assert.equal(seed.episode,'4');
  const rows=[{match:'episode',label:'1080p.HDTV'},{match:'episode',label:'720p.BluRay'}];
  assert.equal(rankReleases(rows,'1080p.BluRay')[0],rows[1]);
  assert.equal(playerKey({target:{},code:'KeyG',key:'ل'}),'G');
  assert.equal(playerKey({target:{},code:'KeyH',key:'ا'}),'H');
});

import { nextRendition } from '../src/sync-policy.js';
test('do not upgrade on a short buffer or when the shared encoder is falling behind',()=>{
  const fast=[0.6,0.3,0.4,0.35];
  assert.equal(nextRendition(1,13,fast),1);
  assert.equal(nextRendition(1,21,[0.6,0.3]),1);
  assert.equal(nextRendition(1,21,fast),2);
  assert.equal(nextRendition(2,31,fast),3);
  assert.equal(nextRendition(3,41,fast),4);
  assert.equal(nextRendition(3,41,[0.2,0.2,0.3,1.3]),3);
  assert.equal(nextRendition(3,8,[0.5,0.6,0.8]),2);
  assert.equal(nextRendition(1,4,[1.4]),0);
  assert.equal(nextRendition(0,4,[2]),0);
});

test('redirected catalog MKV starts on the shared rendition, not a slow direct probe',()=>{
  const online={mode:'online',format:'mkv',title:'Episode'};
  assert.equal(needsConversion({...online,url:'https://example.abrtech.top/video.mkv'},()=>true),true);
  assert.equal(needsConversion({...online,url:'https://example.abrtech.top.other.com/video.mkv'},()=>true),false);
});

import {slowMirror,startReserve} from '../src/playback-route.js';
test('cold mirror gets extra reserve while normal sources and seeks retain their deadlines',()=>{
  assert.equal(slowMirror({format:'mp4',url:'https://files.abrtech.top/f.mp4'}),false);
  assert.equal(startReserve(false,10000),2.3);
  assert.equal(startReserve(true,10000),6.2);
  assert.equal(startReserve(true,15000),10);
  assert.equal(startReserve(true,19000),6.2);
  assert.equal(startReserve(true,21500),2.3);
});
