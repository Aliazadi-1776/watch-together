// From the project root run gjs -m qa/build-icons.mjs with librsvg and Cairo.
// The ASCII art is stored as editable rows and rasterized without system fonts.
import Rsvg from 'gi://Rsvg?version=2.0';
import Cairo from 'cairo';
import GLib from 'gi://GLib';
const chars={
 '#':['01010','01010','11111','01010','11111','01010','01010'],
 '@':['01110','10001','10111','10101','10111','10000','01111'],
 '*':['00000','10101','01110','11111','01110','10101','00000'],
 '+':['00000','00100','00100','11111','00100','00100','00000'],
 '>':['10000','11000','01110','00111','01110','11000','10000'],
 '8':['01110','11011','11011','01110','11011','11011','01110'],
 'M':['10001','11011','11111','11111','11011','11011','11011'],
};
const amber=['#fffef5','#ffebc0','#ffbc63','#ff9046','#ff632d','#ff3939'];
// Mirror the top half. Blunt tips and inset the first rows to round all three corners.
const full=[
 '  @#',
 ' M8#*>',
 'MM8@#**>',
 'MM8@@#**+>',
 'MMM8@@##**+>',
 'MMMM88@@##**+>',
 'MMMM888@@##**++>',
 'MMMMM88@@###**++>>',
 'MMMMM888@@##**+++>>'
];
const tiny=[' #*','M8#*>','MM8@#*>','MM8@#**+>','MM8@#**+>>'];
function draw(rows,theme,scale=1){
 const lines=rows.concat(rows.slice().reverse());
 const w=307/rows.at(-1).length,h=359/lines.length;
 const blocks=[];
 for (const [j,line] of lines.entries())for (const [i,ch] of [...line].entries()){
   if(ch===' ') continue;
   const edge=Math.min(j,lines.length-1-j);
   const inset=edge===0 ? -.42 : edge===1 ? -.34 : edge===2 && i===0 ? .08 : 0;
   const x=132+(i+inset)*w,y=76.5+j*h;
   const color=theme[Math.round(i*5/(rows.at(-1).length-1))];
   let path='';
   chars[ch].forEach((row,r)=>{for (const m of row.matchAll(/1+/g))path+='M'+m.index+' '+r+'h'+m[0].length+'v1h-'+m[0].length+'Z'});
   blocks.push('<path transform="translate('+x+' '+y+') scale('+w/5.78+' '+h/7.65+')" fill="'+color+'" d="'+path+'"/>');
 }
 return '<svg width="512" height="512" viewBox="0 0 512 512" xmlns="http://www.w3.org/2000/svg"><title>Cinema ASCII play</title><rect width="512" height="512" fill="#000"/><g transform="translate(256 256) scale('+scale+') translate(-256 -256)">'+blocks.join('')+'</g></svg>';
}
function paint(svg,ctx,x,y,w){
 const handle=Rsvg.Handle.new_from_data(new TextEncoder().encode(svg));
 ctx.save();ctx.translate(x,y);ctx.scale(w/512,w/512);
 handle.render_document(ctx,new Rsvg.Rectangle({x:0,y:0,width:512,height:512}));ctx.restore();
}
const logo=draw(full,amber);
GLib.file_set_contents('frontend/src/cinema-icon.svg',logo.replaceAll('<path','\n<path')+'\n');
const icons=[
  ['ascii-192.png',192,logo],
  ['ascii-512.png',512,logo],
  ['ascii-mask-512.png',512,draw(full,amber,.956)],
  ['ascii-touch-180.png',180,logo],
  ['ascii-64.png',64,draw(tiny,amber,1.065)]
];
for(const [file,size,svg] of icons) {
 const surface=new Cairo.ImageSurface(Cairo.Format.RGB24,size,size);
 paint(svg,new Cairo.Context(surface),0,0,size);
 surface.writeToPNG('frontend/public/pwa/'+file);
}
