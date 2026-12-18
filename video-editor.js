(()=>{
 'use strict';
 const $=id=>document.getElementById(id);
 const projectKey='current';
 const databaseName='studio-whatsapp-video-editor';
 const maximumSubtitleCues=10000;
 const defaultVisualPalette='Bleu nuit (#1c3150), or doux (#f0cf86) et blanc ; contraste élevé.';
 let databasePromise=null;
 let audioUrl='';
 let outputUrl='';
 let previewAnimation=0;
 let saveTimer=0;
 let exporting=false;
 let audioDuration=0;
 let audioContext=null;
 let audioSource=null;
 let audioDestination=null;
 const sceneImages=new Map();
 const sceneImageUrls=new Map();
 let state={audioBlob:null,audioName:'',srtName:'',srtText:'',scriptJson:'',title:'',visualPalette:defaultVisualPalette,timingMode:'manual',cues:[],scenes:[],format:'portrait'};

 function setStatus(id,message,isError=false){
  const element=$(id);
  element.textContent=message;
  element.classList.toggle('video-editor-status-error',isError);
 }
 function invalidateExport(){
  if(outputUrl)URL.revokeObjectURL(outputUrl);
  outputUrl='';
  $('videoExportResult').pause();
  $('videoExportResult').removeAttribute('src');
  $('videoExportResult').load();
  $('videoExportResult').hidden=true;
  $('downloadVideoProject').removeAttribute('href');
  $('downloadVideoProject').classList.add('hidden');
 }
 function formatTime(seconds){
  if(!Number.isFinite(seconds)||seconds<0)return'0:00';
  const rounded=Math.floor(seconds),hours=Math.floor(rounded/3600),minutes=Math.floor(rounded%3600/60),remaining=rounded%60;
  return hours?`${hours}:${String(minutes).padStart(2,'0')}:${String(remaining).padStart(2,'0')}`:`${minutes}:${String(remaining).padStart(2,'0')}`;
 }
 function parseTimestamp(value){
  const match=value.trim().match(/^(\d{2,}):([0-5]\d):([0-5]\d)[,.](\d{3})$/);
  if(!match)throw Error(`Minutage SRT invalide : ${value}`);
  return Number(match[1])*3600+Number(match[2])*60+Number(match[3])+Number(match[4])/1000;
 }
 function cleanSubtitleText(value){
  return value
   .replace(/<\/?(?:i|b|u|s)(?:\s+[^>]*)?>/gi,'')
   .replace(/<br\s*\/?>/gi,'\n')
   .replace(/&amp;/gi,'&')
   .replace(/&lt;/gi,'<')
   .replace(/&gt;/gi,'>')
   .replace(/&quot;/gi,'"')
   .replace(/&#39;|&apos;/gi,"'")
   .trim();
 }
 function parseSrt(source){
  const normalized=String(source).replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n').trim();
  if(!normalized)throw Error('Le fichier SRT est vide.');
  const blocks=normalized.split(/\n[ \t]*\n+/),cues=[];
  for(const block of blocks){
   const lines=block.split('\n'),timeIndex=lines.findIndex(line=>line.includes('-->'));
   if(timeIndex<0)continue;
   const times=lines[timeIndex].match(/^\s*(\d{2,}:\d{2}:\d{2}[,.]\d{3})\s+-->\s+(\d{2,}:\d{2}:\d{2}[,.]\d{3})(?:\s+.*)?$/);
   if(!times)throw Error(`Ligne de minutage SRT invalide : ${lines[timeIndex]}`);
   const start=parseTimestamp(times[1]),end=parseTimestamp(times[2]),text=cleanSubtitleText(lines.slice(timeIndex+1).join('\n'));
   if(end<=start)throw Error('Un sous-titre se termine avant ou au moment de son début.');
   if(text)cues.push({start,end,text});
   if(cues.length>maximumSubtitleCues)throw Error(`Le SRT dépasse la limite de ${maximumSubtitleCues} sous-titres.`);
  }
  if(!cues.length)throw Error('Aucun sous-titre valide trouvé. Vérifie le format SRT et ses minutages.');
  return cues.sort((left,right)=>left.start-right.start||left.end-right.end);
 }
 function parseScriptTime(value,label){
  if(typeof value==='number'&&Number.isFinite(value)&&value>=0)return value;
  if(typeof value==='string')return parseTimestamp(value);
  throw Error(`${label} doit être un nombre de secondes ou un minutage HH:MM:SS,mmm.`);
 }
 function availablePosterStyles(){
  const selector=$('sermonTemplate');
  if(!selector)throw Error('La liste des modèles d’affiche de l’application est introuvable.');
  return Array.from(selector.options).map(option=>({id:option.value,label:option.textContent.trim()})).filter(style=>style.id&&style.label);
 }
 function parseVideoScript(source){
  let project;
  try{project=JSON.parse(source);}catch(error){throw Error(`JSON invalide : ${error.message}`);}
  if(!project||typeof project!=='object'||Array.isArray(project))throw Error('Le script doit être un objet JSON.');
  if(!Array.isArray(project.scenes)||!project.scenes.length)throw Error('Le script doit contenir au moins une scène dans « scenes ».');
  if(project.scenes.length>150)throw Error('Le script dépasse la limite de 150 scènes.');
  if(!Array.isArray(project.subtitles)||!project.subtitles.length)throw Error('Le script doit contenir des sous-titres minutés dans « subtitles ».');
  if(project.subtitles.length>maximumSubtitleCues)throw Error(`Le script dépasse la limite de ${maximumSubtitleCues} sous-titres.`);
  const posterStyles=new Map(availablePosterStyles().map(style=>[style.id,style.label]));
  const scenes=project.scenes.map((item,index)=>{
   if(!item||typeof item!=='object'||Array.isArray(item))throw Error(`La scène ${index+1} doit être un objet JSON.`);
   const type=String(item.type||'').trim().toLowerCase();
   if(!['verse','text','image'].includes(type))throw Error(`Type invalide à la scène ${index+1} : utilise verse, text ou image.`);
   const startSeconds=parseScriptTime(item.start,`Début de la scène ${index+1}`),endSeconds=parseScriptTime(item.end,`Fin de la scène ${index+1}`);
   if(endSeconds<=startSeconds)throw Error(`La fin de la scène ${index+1} doit être après son début.`);
   const heading=String(item.heading||'').trim(),reference=String(item.reference||'').trim(),body=String(item.body||'').trim(),imagePrompt=String(item.imagePrompt||'').trim();
   const posterStyle=String(item.posterStyle||'classic').trim();
   if(!posterStyles.has(posterStyle))throw Error(`Modèle invalide à la scène ${index+1} : choisis un identifiant exact parmi ceux proposés par le prompt.`);
   if((type==='verse'||type==='text')&&!body)throw Error(`La scène ${index+1} doit contenir le texte à afficher.`);
   if(type==='verse'&&!reference)throw Error(`La scène ${index+1} est un verset : ajoute sa référence dans « reference ».`);
   if(type==='image'&&!imagePrompt)throw Error(`La scène ${index+1} est une image : ajoute un prompt d’illustration dans « imagePrompt ».`);
   return{id:`script-${index}-${Date.now()}`,type,heading,reference,body,imagePrompt,posterStyle,startSeconds,endSeconds,durationSeconds:endSeconds-startSeconds,autoDuration:false,imageBlob:null,imageName:''};
  }).sort((left,right)=>left.startSeconds-right.startSeconds);
  if(scenes[0].startSeconds>1)throw Error('La première scène doit commencer près du début de la piste (00:00:00,000).');
  for(let index=1;index<scenes.length;index++){
   if(scenes[index].startSeconds<scenes[index-1].endSeconds-.05)throw Error(`Les scènes ${index} et ${index+1} se chevauchent. Corrige leurs minutages pour rendre l’ordre visuel clair.`);
  }
  const cues=project.subtitles.map((item,index)=>{
   if(!item||typeof item!=='object'||Array.isArray(item))throw Error(`Le sous-titre ${index+1} doit être un objet JSON.`);
   const start=parseScriptTime(item.start,`Début du sous-titre ${index+1}`),end=parseScriptTime(item.end,`Fin du sous-titre ${index+1}`),text=cleanSubtitleText(String(item.text||''));
   if(end<=start)throw Error(`La fin du sous-titre ${index+1} doit être après son début.`);
   if(!text)throw Error(`Le sous-titre ${index+1} ne contient aucun texte.`);
   return{start,end,text};
  }).sort((left,right)=>left.start-right.start||left.end-right.end);
  const title=String(project.title||'').trim().slice(0,120);
  return{title,scenes,cues};
 }
 function buildVideoPrompt(){
  const duration=audioDuration?formatTime(audioDuration):'durée totale du fichier audio importé';
  const palette=$('videoVisualPalette').value.trim()||defaultVisualPalette;
  const imageFormat=state.format==='portrait'?'vertical 9:16 (1080 × 1920)':'horizontal 16:9 (1920 × 1080)';
  const posterStyles=availablePosterStyles();
  const posterStyleList=posterStyles.map(style=>`- "${style.id}" : ${style.label}`).join('\n');
  return`Tu es mon assistant de montage vidéo. À partir du SRT ou de la transcription que je vais coller après ce prompt, prépare un script de montage pour une vidéo YouTube claire et captivante.

Audio importé dans l’application : ${state.audioName||'pas encore sélectionné'}
Durée de référence : ${duration}
Format des visuels : ${imageFormat}
Palette cohérente avec les affiches de l’application : ${palette}

Modèles d’affiche réellement disponibles dans l’application :
${posterStyleList}

Consignes :
- Utilise les minutages du SRT comme référence et conserve tout son contenu dans les sous-titres, sans inventer ni supprimer de paroles. Répartis les sous-titres pour qu’ils soient faciles à lire et synchronisés.
- Prépare des scènes visuelles qui couvrent la durée de l’audio, en regroupant les sous-titres par idées plutôt qu’en créant une affiche pour chaque ligne.
- Choisis le type "verse" seulement pour une citation biblique clairement identifiable et conserve sa référence exacte ; n’invente jamais de référence. Utilise "text" pour les autres affiches.
- Pour chaque scène, choisis un "posterStyle" parmi les identifiants listés ci-dessus. Varie les modèles d’affiche au fil de la vidéo : utilise plusieurs styles adaptés au contenu au lieu d’imposer le même modèle partout. Garde toutefois la palette de couleurs choisie comme fil conducteur.
- Choisis "image" lorsqu’une illustration ou une vraie photo renforcerait le message. Pour chaque scène "image", écris dans "imagePrompt" un prompt détaillé, directement copiable dans un générateur d’images, inspiré du modèle indiqué par "posterStyle" et respectant la palette ainsi que le format ${imageFormat}. Indique une composition harmonieuse avec les affiches, une zone calme pour ajouter du texte ensuite, et demande de ne générer ni texte, ni lettres, ni logo ; l’application affichera le texte séparément.
- Garde les textes des affiches courts et lisibles. Ne mets pas le texte intégral des sous-titres dans les affiches.
- Les scènes ne doivent pas se chevaucher. La première commence à 00:00:00,000 ; ordonne les scènes et étends la dernière jusqu’à la fin de l’audio.
- Réponds uniquement avec un JSON valide, sans Markdown, commentaire ni bloc de code. Les temps utilisent HH:MM:SS,mmm.

Schéma obligatoire :
{
  "title": "Titre court de la vidéo",
  "scenes": [
    {"start":"00:00:00,000","end":"00:00:20,000","type":"verse","posterStyle":"parchment","heading":"Titre facultatif","reference":"Référence exacte ou chaîne vide","body":"Texte court de l’affiche","imagePrompt":""},
    {"start":"00:00:20,000","end":"00:00:40,000","type":"image","posterStyle":"photo","heading":"Titre facultatif","reference":"","body":"Texte facultatif à superposer","imagePrompt":"Prompt d’image complet, assorti au modèle photo et à la palette"}
  ],
  "subtitles": [
    {"start":"00:00:00,000","end":"00:00:03,000","text":"Texte du sous-titre"}
  ]
}

Valeurs possibles pour scenes[].type : "verse", "text" ou "image". Pour chaque scène, fournis un identifiant "posterStyle" exact de la liste et varie les styles dans le montage. Pour chaque scène "image", indique obligatoirement un prompt prêt à copier dans "imagePrompt" ainsi que start et end ; le panneau de l’application affichera le style choisi, le minutage et permettra de copier le prompt seul ou toute la liste. Pour chaque sous-titre, fournis start, end et text. N’ajoute aucune propriété non nécessaire.`;
 }
 function formatPromptTime(seconds){
  const milliseconds=Math.round(seconds*1000),hours=Math.floor(milliseconds/3600000),minutes=Math.floor(milliseconds%3600000/60000),wholeSeconds=Math.floor(milliseconds%60000/1000),fraction=milliseconds%1000;
  return`${String(hours).padStart(2,'0')}:${String(minutes).padStart(2,'0')}:${String(wholeSeconds).padStart(2,'0')},${String(fraction).padStart(3,'0')}`;
 }
 function formatPromptDuration(seconds){
  return`${(Math.round(seconds*1000)/1000).toFixed(3).replace(/\.?0+$/,'').replace('.',',')} s`;
 }
 function imagePromptText(scene,timing,index){
  const start=formatPromptTime(timing.start),end=formatPromptTime(timing.end),duration=formatPromptDuration(timing.end-timing.start);
  const palette=$('videoVisualPalette').value.trim()||defaultVisualPalette,imageFormat=state.format==='portrait'?'vertical 9:16':'horizontal 16:9';
  const style=availablePosterStyles().find(item=>item.id===scene.posterStyle);
  return`Image ${index} · ${start}–${end} · durée ${duration}\nModèle d’affiche : ${style?.label||scene.posterStyle}\nPalette à respecter : ${palette}\nFormat de l’image : ${imageFormat}\nPrompt à copier :\n${scene.imagePrompt}`;
 }
 async function copyText(text,textarea,statusId,successMessage){
  try{
   await navigator.clipboard.writeText(text);
   setStatus(statusId,successMessage);
  }catch(error){
   textarea.focus();textarea.select();
   setStatus(statusId,'Copie automatique indisponible. Le texte est sélectionné : copie-le manuellement.');
  }
 }
 function renderVideoImagePrompts(){
  const panel=$('videoImagePromptPanel'),list=$('videoImagePromptList'),timings=sceneTimings();
  const imageScenes=state.scenes.map((scene,index)=>({scene,index,timing:timings[index]}))
   .filter(item=>item.scene.type==='image'&&item.scene.imagePrompt);
  panel.hidden=!imageScenes.length;
  list.replaceChildren();
  if(!imageScenes.length)return;
  const allPrompts=[];
  imageScenes.forEach((item,promptIndex)=>{
   const prompt=imagePromptText(item.scene,item.timing,promptIndex+1);
   allPrompts.push(prompt);
   const card=document.createElement('article');card.className='video-image-prompt-card';
   const style=availablePosterStyles().find(option=>option.id===item.scene.posterStyle);
   const heading=document.createElement('h5');heading.textContent=`Image ${promptIndex+1} · ${style?.label||'Style classique'} · scène ${item.index+1} · ${formatPromptTime(item.timing.start)}–${formatPromptTime(item.timing.end)} (${formatPromptDuration(item.timing.end-item.timing.start)})`;
   const textarea=document.createElement('textarea');textarea.readOnly=true;textarea.value=prompt;textarea.setAttribute('aria-label',`Prompt de l’image ${promptIndex+1}`);
   const button=document.createElement('button');button.type='button';button.textContent=`Copier le prompt de l’image ${promptIndex+1}`;
   button.addEventListener('click',()=>copyText(prompt,textarea,'videoImagePromptStatus',`Prompt de l’image ${promptIndex+1} copié avec son minutage.`));
   card.append(heading,textarea,button);list.append(card);
  });
  const allTextarea=document.createElement('textarea');allTextarea.className='video-image-prompt-copy-buffer';allTextarea.readOnly=true;allTextarea.value=allPrompts.join('\n\n');
  allTextarea.setAttribute('aria-label','Tous les prompts d’images avec leurs minutages');list.append(allTextarea);
  $('copyAllVideoImagePrompts').onclick=()=>copyText(allTextarea.value,allTextarea,'videoImagePromptStatus',imageScenes.length===1?'1 prompt copié avec son minutage.':`${imageScenes.length} prompts copiés avec leurs minutages.`);
  setStatus('videoImagePromptStatus',`${imageScenes.length} prompt${imageScenes.length>1?'s':''} d’images prêt${imageScenes.length>1?'s':''} · format ${state.format==='portrait'?'9:16':'16:9'}.`);
 }
 function resequenceScriptScenes(){
  let cursor=state.scenes.length?Math.min(...state.scenes.map(scene=>scene.startSeconds||0)):0;
  for(const scene of state.scenes){
   const duration=Math.max(.1,scene.endSeconds-scene.startSeconds);
   scene.startSeconds=cursor;scene.endSeconds=cursor+duration;scene.durationSeconds=duration;cursor=scene.endSeconds;
  }
 }
 async function attachSceneImage(sceneId,file){
  if(!file?.type.startsWith('image/'))throw Error('Choisis un fichier image valide.');
  const scene=state.scenes.find(item=>item.id===sceneId);
  if(!scene)throw Error('La scène à modifier n’existe plus.');
  const loaded=await createImage(file);
  if(sceneImageUrls.has(scene.id))URL.revokeObjectURL(sceneImageUrls.get(scene.id));
  sceneImageUrls.set(scene.id,loaded.url);sceneImages.set(scene.id,loaded.image);
  scene.imageBlob=file;scene.imageName=file.name;
  renderSceneList();scheduleSave();
 }
 function applyVideoScript(){
  try{
   const parsed=parseVideoScript($('videoScriptJson').value);
   for(const url of sceneImageUrls.values())URL.revokeObjectURL(url);
   sceneImageUrls.clear();sceneImages.clear();
   state.title=parsed.title;state.scriptJson=$('videoScriptJson').value;state.timingMode='script';state.scenes=parsed.scenes;state.cues=parsed.cues;state.srtText='';state.srtName='';
   $('videoSrtFile').value='';$('videoSrtSource').value='';
   setStatus('videoSrtInfo',`${parsed.cues.length} sous-titres chargés depuis le script de l’IA.`);
   setStatus('videoScriptStatus',`Script lu : ${parsed.scenes.length} scènes et ${parsed.cues.length} sous-titres${parsed.title?` · ${parsed.title}`:''}.`);
   renderSceneList();scheduleSave();
  }catch(error){setStatus('videoScriptStatus',`Script non appliqué : ${error.message}`,true);}
 }
 function openDatabase(){
  if(databasePromise)return databasePromise;
  databasePromise=new Promise((resolve,reject)=>{
   if(!('indexedDB'in window)){reject(Error('IndexedDB indisponible dans ce navigateur.'));return;}
   const request=indexedDB.open(databaseName,1);
   request.onupgradeneeded=()=>{if(!request.result.objectStoreNames.contains('projects'))request.result.createObjectStore('projects',{keyPath:'id'});};
   request.onsuccess=()=>{request.result.onversionchange=()=>request.result.close();resolve(request.result);};
   request.onerror=()=>reject(request.error||Error('Impossible d’ouvrir le stockage local du montage vidéo.'));
  });
  return databasePromise;
 }
 async function saveProject(){
  const database=await openDatabase();
  const record={
   id:projectKey,audioBlob:state.audioBlob,audioName:state.audioName,srtName:state.srtName,srtText:state.srtText,scriptJson:state.scriptJson,title:state.title,visualPalette:state.visualPalette,timingMode:state.timingMode,cues:state.cues,
   scenes:state.scenes.map(scene=>({id:scene.id,type:scene.type,heading:scene.heading,reference:scene.reference,body:scene.body,imagePrompt:scene.imagePrompt||'',posterStyle:scene.posterStyle||'classic',startSeconds:scene.startSeconds,endSeconds:scene.endSeconds,durationSeconds:scene.durationSeconds,autoDuration:scene.autoDuration,imageBlob:scene.imageBlob||null,imageName:scene.imageName||''})),
   format:state.format,updatedAt:Date.now()
  };
  await new Promise((resolve,reject)=>{
   const transaction=database.transaction('projects','readwrite'),request=transaction.objectStore('projects').put(record);
   transaction.oncomplete=resolve;
   transaction.onerror=()=>reject(transaction.error||request.error||Error('Échec de la sauvegarde du projet vidéo.'));
   transaction.onabort=()=>reject(transaction.error||Error('La sauvegarde locale du projet vidéo a été annulée.'));
  });
  setStatus('videoProjectStorageStatus','Projet et médias enregistrés localement sur cet appareil.');
 }
 function scheduleSave(){
  invalidateExport();
  updateExportAvailability();
  clearTimeout(saveTimer);
  saveTimer=setTimeout(()=>saveProject().catch(error=>setStatus('videoProjectStorageStatus',`Sauvegarde locale impossible : ${error.message}`,true)),350);
 }
 async function readProject(){
  const database=await openDatabase();
  return new Promise((resolve,reject)=>{
   const transaction=database.transaction('projects','readonly'),request=transaction.objectStore('projects').get(projectKey);
   request.onsuccess=()=>resolve(request.result||null);
   request.onerror=()=>reject(request.error||Error('Impossible de lire le projet vidéo enregistré.'));
  });
 }
 function resetObjectUrl(){
  if(audioUrl)URL.revokeObjectURL(audioUrl);
  audioUrl='';
 }
 function setAudioBlob(blob,name){
  resetObjectUrl();
  state.audioBlob=blob;
  state.audioName=name||'audio';
  audioDuration=0;
  const audio=$('videoAudio');
  audio.pause();
  audioUrl=URL.createObjectURL(blob);
  audio.src=audioUrl;
  audio.hidden=false;
  audio.load();
  $('videoPreviewSeek').value='0';
  $('videoPreviewTime').textContent='0:00 / 0:00';
  setStatus('videoAudioInfo',`Chargement de « ${state.audioName} »…`);
 }
 function createImage(blob){
  return new Promise((resolve,reject)=>{
   const url=URL.createObjectURL(blob),image=new Image();
   image.onload=()=>resolve({url,image});
   image.onerror=()=>{URL.revokeObjectURL(url);reject(Error('Cette image ne peut pas être lue par le navigateur.'));};
   image.src=url;
  });
 }
 async function loadSceneImage(scene){
  if(!scene.imageBlob)return;
  const loaded=await createImage(scene.imageBlob);
  if(sceneImageUrls.has(scene.id))URL.revokeObjectURL(sceneImageUrls.get(scene.id));
  sceneImageUrls.set(scene.id,loaded.url);
  sceneImages.set(scene.id,loaded.image);
 }
 function sceneTimings(){
  if(state.timingMode==='script')return state.scenes.map(scene=>({scene,start:scene.startSeconds,end:scene.endSeconds}));
  let cursor=0;
  return state.scenes.map((scene,index)=>{
   const start=cursor,requested=Math.max(.1,Number(scene.durationSeconds)||.1);
   const end=index===state.scenes.length-1&&audioDuration>cursor?audioDuration:cursor+requested;
   cursor=end;
   return{scene,start,end};
  });
 }
 function totalRequestedDuration(){
  return state.scenes.reduce((total,scene)=>total+Math.max(.1,Number(scene.durationSeconds)||.1),0);
 }
 function rebalanceAutomaticDurations(){
  if(!audioDuration)return;
  const automatic=state.scenes.filter(scene=>scene.autoDuration),fixed=state.scenes.filter(scene=>!scene.autoDuration).reduce((sum,scene)=>sum+Math.max(.1,Number(scene.durationSeconds)||.1),0);
  if(!automatic.length)return;
  const remaining=Math.max(.1,audioDuration-fixed),share=remaining/automatic.length;
  automatic.forEach(scene=>{scene.durationSeconds=Math.max(.1,share);});
 }
 function wrapText(context,text,maxWidth,maxLines=20){
  const lines=[];
  for(const paragraph of String(text).split('\n')){
   if(!paragraph){lines.push('');continue;}
   let line='';
   for(const word of paragraph.split(/\s+/)){
    const candidate=line?`${line} ${word}`:word;
    if(context.measureText(candidate).width<=maxWidth){line=candidate;continue;}
    if(line)lines.push(line);
    if(context.measureText(word).width<=maxWidth){line=word;continue;}
    let part='';
    for(const character of Array.from(word)){
     if(part&&context.measureText(part+character).width>maxWidth){lines.push(part);part=character;}
     else part+=character;
    }
    line=part;
   }
   if(line)lines.push(line);
  }
  if(lines.length>maxLines){lines.length=maxLines;const finalLine=lines[maxLines-1];lines[maxLines-1]=finalLine.length>3?`${finalLine.slice(0,-1)}…`:'…';}
  return lines;
 }
 function drawTextBlock(context,text,x,top,width,height,fontSize,color,weight=600){
  let size=fontSize,lines=[];
  while(size>=18){
   context.font=`${weight} ${size}px system-ui, sans-serif`;
   lines=wrapText(context,text,width,24);
   if(lines.length*size*1.24<=height)break;
   size*=.9;
  }
  context.font=`${weight} ${Math.max(18,size)}px system-ui, sans-serif`;
  context.fillStyle=color;
  context.textAlign='center';
  context.textBaseline='top';
  const lineHeight=Math.max(22,Math.max(18,size)*1.24);
  lines.forEach((line,index)=>context.fillText(line,x,top+index*lineHeight,width));
  return lines.length*lineHeight;
 }
 function drawImageCover(context,image,width,height){
  const scale=Math.max(width/image.width,height/image.height),drawWidth=image.width*scale,drawHeight=image.height*scale;
  context.drawImage(image,(width-drawWidth)/2,(height-drawHeight)/2,drawWidth,drawHeight);
 }
 function getActiveCues(time){
  return state.cues.filter(cue=>time>=cue.start&&time<cue.end).slice(0,2);
 }
 function drawFrame(context,time){
  const canvas=context.canvas,width=canvas.width,height=canvas.height,isPortrait=height>width;
  const gradient=context.createLinearGradient(0,0,width,height);
  gradient.addColorStop(0,'#1c3150');gradient.addColorStop(.52,'#17243a');gradient.addColorStop(1,'#080d17');
  context.fillStyle=gradient;context.fillRect(0,0,width,height);
  const timings=sceneTimings();
  const timing=timings.find(item=>time>=item.start&&time<item.end)||[...timings].reverse().find(item=>time>=item.start)||timings[0];
  const scene=timing?.scene;
  if(scene?.type==='image'){
   const image=sceneImages.get(scene.id);
   if(image)drawImageCover(context,image,width,height);
  }
  const overlay=context.createLinearGradient(0,0,0,height);
  overlay.addColorStop(0,'rgba(4,8,18,.54)');overlay.addColorStop(.45,'rgba(4,8,18,.4)');overlay.addColorStop(1,'rgba(3,6,14,.8)');
  context.fillStyle=overlay;context.fillRect(0,0,width,height);
  const panelWidth=width*.88,panelHeight=height*.58,panelX=(width-panelWidth)/2,panelY=height*.12;
  context.fillStyle='rgba(8,13,24,.24)';context.beginPath();context.roundRect(panelX,panelY,panelWidth,panelHeight,Math.min(width*.035,36));context.fill();
  if(scene){
   let y=height*.2;
   if(scene.heading){
    y+=drawTextBlock(context,scene.heading,width/2,y,width*.78,height*.11,width*(isPortrait?.054:.04),'#fff',800)+height*.025;
   }
   if(scene.reference){
    y+=drawTextBlock(context,scene.reference,width/2,y,width*.8,height*.07,width*(isPortrait?.038:.026),'#f0cf86',750)+height*.018;
   }
   if(scene.body){
    const available=Math.max(height*.14,height*.72-y);
    drawTextBlock(context,scene.body,width/2,y,width*.8,Math.min(height*.48,available),width*(isPortrait?.052:.035),'#fff',600);
   }
  }else{
   drawTextBlock(context,'Ajoute une scène pour commencer',width/2,height*.42,width*.8,height*.16,width*.045,'#fff',700);
  }
  const activeCues=getActiveCues(time),caption=activeCues.map(cue=>cue.text).join('\n');
  $('videoPreviewCaption').textContent=caption||'Aucun sous-titre à cette position.';
  if(caption){
   const fontSize=width*(isPortrait?.033:.027),padding=width*.028,maxWidth=width*.88;
   context.font=`650 ${fontSize}px system-ui, sans-serif`;
   const lines=wrapText(context,caption,maxWidth-padding*2,4),lineHeight=fontSize*1.25,boxHeight=lines.length*lineHeight+padding*2,boxWidth=maxWidth,boxX=(width-boxWidth)/2,boxY=height*.83-boxHeight/2;
   context.fillStyle='rgba(5,8,15,.88)';context.beginPath();context.roundRect(boxX,boxY,boxWidth,boxHeight,Math.min(width*.02,20));context.fill();
   context.fillStyle='#fff';context.textAlign='center';context.textBaseline='top';
   lines.forEach((line,index)=>context.fillText(line,width/2-padding,boxY+padding+index*lineHeight,maxWidth-padding*2));
  }
 }
 function setCanvasFormat(){
  const canvas=$('videoPreviewCanvas');
  state.format=$('videoFormat').value;
  canvas.width=state.format==='portrait'?1080:1920;
  canvas.height=state.format==='portrait'?1920:1080;
  renderPreview();
 }
 function renderPreview(){
  const audio=$('videoAudio'),canvas=$('videoPreviewCanvas'),context=canvas.getContext('2d');
  if(!context)return;
  const time=Number.isFinite(audio.currentTime)?audio.currentTime:0;
  drawFrame(context,time);
  const duration=audioDuration||0;
  $('videoPreviewTime').textContent=`${formatTime(time)} / ${formatTime(duration)}`;
  if(duration>0){$('videoPreviewSeek').max=String(duration);$('videoPreviewSeek').value=String(Math.min(duration,time));}
 }
 function startPreviewAnimation(){
  if(previewAnimation)return;
  const animate=()=>{
   if($('videoAudio').paused){previewAnimation=0;renderPreview();return;}
   renderPreview();previewAnimation=requestAnimationFrame(animate);
  };
  previewAnimation=requestAnimationFrame(animate);
 }
 function updateSceneStatus(){
  const count=state.scenes.length;
  if(!count){setStatus('videoSceneStatus','Aucune scène ajoutée.');return;}
  const timings=sceneTimings(),total=totalRequestedDuration(),scriptMode=state.timingMode==='script',overrun=!scriptMode&&audioDuration>0&&total>audioDuration+.05;
  const summary=timings.map((item,index)=>`${index+1}. ${formatTime(item.start)}–${formatTime(item.end)}`).join(' · ');
  if(overrun){setStatus('videoSceneStatus',`Les durées dépassent la piste audio de ${formatTime(total-audioDuration)}. Réduis une ou plusieurs scènes. ${summary}`,true);return;}
  const lastEnd=timings[timings.length-1]?.end||0;
  const coverageNote=audioDuration>0&&lastEnd<audioDuration-.05?' · la dernière scène restera affichée jusqu’à la fin de l’audio.':'';
  setStatus('videoSceneStatus',`${count} scène${count>1?'s':''} · ${summary}${scriptMode?' · scènes synchronisées par le script.':''}${coverageNote}`);
 }
 function updateExportAvailability(){
  const audioReady=audioDuration>0&&Number.isFinite(audioDuration),sceneReady=state.scenes.length>0,subtitlesReady=state.cues.length>0;
  const imagesReady=state.scenes.every(scene=>scene.type!=='image'||sceneImages.has(scene.id));
  const fitsTrack=state.timingMode==='script'||!audioReady||totalRequestedDuration()<=audioDuration+.05;
  const supported=typeof MediaRecorder!=='undefined'&&typeof $('videoPreviewCanvas').captureStream==='function';
  $('exportVideoProject').disabled=exporting||!audioReady||!sceneReady||!subtitlesReady||!imagesReady||!fitsTrack||!supported;
  $('videoPreviewPlay').disabled=!audioReady||exporting;
  $('videoPreviewSeek').disabled=!audioReady||exporting;
  if(!exporting&&!outputUrl){
   const message=!audioReady?'Choisis un audio lisible pour préparer le montage.':
    !sceneReady?'Colle un script JSON créé avec le prompt, ou ajoute une scène manuellement.':
    !subtitlesReady?'Ajoute les sous-titres dans le script JSON ; importer un SRT directement reste facultatif.':
    !imagesReady?'Joins une vraie image à chaque scène de type « Image ».':
    !fitsTrack?'Réduis les durées des scènes avant l’export.':
    'Montage prêt. Vérifie l’aperçu puis crée la vidéo complète.';
   setStatus('videoExportStatus',message,!fitsTrack);
  }
  updateSceneStatus();
 }
 function renderSceneList(){
  const list=$('videoSceneList'),fragment=document.createDocumentFragment(),timings=sceneTimings();
  const posterStyleLabels=new Map(availablePosterStyles().map(style=>[style.id,style.label]));
  state.scenes.forEach((scene,index)=>{
   const row=document.createElement('article');row.className='video-scene-row';
   const copy=document.createElement('div');copy.className='video-scene-copy';
   const title=document.createElement('strong');
   const typeLabel=scene.type==='verse'?'Verset':scene.type==='image'?'Image':'Texte';
   title.textContent=`${index+1}. ${typeLabel} · ${posterStyleLabels.get(scene.posterStyle||'classic')||'Classique — nuit et or'}${scene.heading?` · ${scene.heading}`:''}`;
   const description=document.createElement('span');
   const content=[scene.reference,scene.body,scene.imagePrompt,scene.imageName].filter(Boolean).join(' — ');
   description.textContent=`${timings[index]?`${formatTime(timings[index].start)}–${formatTime(timings[index].end)} · `:''}${content.slice(0,180)}`;
   copy.append(title,description);
   if(scene.type==='image'){
    const imageLabel=document.createElement('label');imageLabel.className='video-scene-image-label';imageLabel.textContent=scene.imageName?'Remplacer l’image':'Joindre une vraie image';
    const imageInput=document.createElement('input');imageInput.type='file';imageInput.accept='image/*';imageInput.className='video-scene-image-input';imageInput.setAttribute('aria-label',`Joindre une image à la scène ${index+1}`);
    imageInput.addEventListener('change',()=>{
     const file=imageInput.files[0];if(file)attachSceneImage(scene.id,file).catch(error=>setStatus('videoSceneStatus',`Image non ajoutée : ${error.message}`,true));
    });
    imageLabel.append(imageInput);copy.append(imageLabel);
   }
   const actions=document.createElement('div');actions.className='video-scene-actions';
   if(state.timingMode==='script'){
    const duration=document.createElement('span');duration.className='video-scene-duration';duration.textContent=`${Math.max(1,Math.round(scene.endSeconds-scene.startSeconds))} s`;actions.append(duration);
   }else{
    const durationLabel=document.createElement('label');durationLabel.className='video-scene-duration';durationLabel.textContent='s';
    const durationInput=document.createElement('input');durationInput.type='number';durationInput.min='.1';durationInput.max='3600';durationInput.step='1';durationInput.value=String(Math.round(scene.durationSeconds));durationInput.setAttribute('aria-label',`Durée de la scène ${index+1} en secondes`);
    durationInput.addEventListener('change',()=>{
     const value=Number(durationInput.value);
     if(!Number.isFinite(value)||value<.1){setStatus('videoSceneStatus','La durée d’une scène doit être supérieure à zéro.',true);durationInput.value=String(Math.max(1,Math.round(scene.durationSeconds)));return;}
     scene.durationSeconds=value;scene.autoDuration=false;rebalanceAutomaticDurations();renderSceneList();renderPreview();updateExportAvailability();scheduleSave();
    });
    durationLabel.prepend(durationInput);actions.append(durationLabel);
   }
   const up=document.createElement('button');up.type='button';up.textContent='↑';up.title='Monter cette scène';up.setAttribute('aria-label',`Monter la scène ${index+1}`);up.disabled=index===0;up.onclick=()=>moveScene(index,-1);
   const down=document.createElement('button');down.type='button';down.textContent='↓';down.title='Descendre cette scène';down.setAttribute('aria-label',`Descendre la scène ${index+1}`);down.disabled=index===state.scenes.length-1;down.onclick=()=>moveScene(index,1);
   const remove=document.createElement('button');remove.type='button';remove.textContent='×';remove.className='danger';remove.title='Supprimer cette scène';remove.setAttribute('aria-label',`Supprimer la scène ${index+1}`);remove.onclick=()=>removeScene(index);
   actions.append(up,down,remove);row.append(copy,actions);fragment.append(row);
  });
  list.replaceChildren(fragment);
  renderVideoImagePrompts();
  renderPreview();updateExportAvailability();
 }
 function moveScene(index,offset){
  const target=index+offset;
  if(target<0||target>=state.scenes.length)return;
  [state.scenes[index],state.scenes[target]]=[state.scenes[target],state.scenes[index]];
  if(state.timingMode==='script')resequenceScriptScenes();
  renderSceneList();scheduleSave();
 }
 function removeScene(index){
  const [removed]=state.scenes.splice(index,1);
  if(sceneImageUrls.has(removed.id)){URL.revokeObjectURL(sceneImageUrls.get(removed.id));sceneImageUrls.delete(removed.id);}
  sceneImages.delete(removed.id);rebalanceAutomaticDurations();renderSceneList();scheduleSave();
 }
 function updateSceneFields(){
  const type=$('videoSceneType').value;
  $('videoSceneReferenceField').hidden=type!=='verse';
  $('videoSceneImageField').hidden=type!=='image';
  $('videoSceneBody').placeholder=type==='verse'?'Saisis le texte du verset.':type==='image'?'Texte facultatif à superposer à l’image.':'Saisis le texte de l’affiche.';
 }
 async function addScene(){
  const type=$('videoSceneType').value,heading=$('videoSceneHeading').value.trim(),reference=type==='verse'?$('videoSceneReference').value.trim():'',body=$('videoSceneBody').value.trim(),file=$('videoSceneImage').files[0]||null;
  if((type==='verse'||type==='text')&&!body){setStatus('videoSceneStatus','Saisis le texte à afficher avant d’ajouter cette scène.',true);return;}
  if(type==='verse'&&!reference){setStatus('videoSceneStatus','Ajoute la référence biblique de ce verset.',true);return;}
  if(type==='image'&&!file){setStatus('videoSceneStatus','Choisis une image ou une photo pour cette scène.',true);return;}
  if(type==='image'&&!file.type.startsWith('image/')){setStatus('videoSceneStatus','Le fichier sélectionné n’est pas une image.',true);return;}
  const id=typeof crypto.randomUUID==='function'?crypto.randomUUID():`${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const scene={id,type,heading,reference,body,posterStyle:$('sermonTemplate').value||'classic',durationSeconds:audioDuration||30,autoDuration:true,imageBlob:file,imageName:file?.name||''};
  try{
   if(state.timingMode==='script'){
    state.scenes.forEach(item=>{item.durationSeconds=Math.max(.1,item.endSeconds-item.startSeconds);item.autoDuration=false;});
    state.timingMode='manual';
   }
   if(file)await loadSceneImage(scene);
   state.scenes.push(scene);rebalanceAutomaticDurations();renderSceneList();scheduleSave();
   $('videoSceneHeading').value='';$('videoSceneReference').value='';$('videoSceneBody').value='';$('videoSceneImage').value='';
   setStatus('videoSceneStatus',`${state.scenes.length} scène${state.scenes.length>1?'s':''} dans le montage.`);
  }catch(error){setStatus('videoSceneStatus',`Impossible d’ajouter cette scène : ${error.message}`,true);}
 }
 function safeFileName(value){
  return String(value||'video-studio').replace(/\.[^.]+$/,'').replace(/[<>:"/\\|?*\u0000-\u001f]/g,'-').trim().replace(/\s+/g,'-').replace(/-+/g,'-').slice(0,80)||'video-studio';
 }
 async function copyPrompt(){
  const prompt=buildVideoPrompt();
  $('videoPromptText').value=prompt;
  try{
   await navigator.clipboard.writeText(prompt);
   setStatus('videoScriptStatus','Prompt copié. Colle-le dans l’IA, puis ajoute ton SRT ou ta transcription.');
  }catch(error){
   $('videoPromptText').focus();$('videoPromptText').select();
   setStatus('videoScriptStatus','Copie automatique indisponible. Le prompt est sélectionné : copie-le, colle-le dans l’IA, puis ajoute ton SRT.');
  }
 }
 function videoMimeType(){
  const candidates=['video/webm;codecs=vp8,opus','video/webm;codecs=vp9,opus','video/webm','video/mp4;codecs=avc1.42E01E,mp4a.40.2','video/mp4'];
  return candidates.find(type=>MediaRecorder.isTypeSupported(type))||'';
 }
 async function captureAudioStream(audio){
  if(typeof audio.captureStream==='function'){
   const captured=audio.captureStream();
   if(captured.getAudioTracks().length)return captured;
   captured.getTracks().forEach(track=>track.stop());
  }
  const AudioContextConstructor=window.AudioContext||window.webkitAudioContext;
  if(!AudioContextConstructor)throw Error('La lecture audio exportable n’est pas prise en charge par ce navigateur.');
  if(!audioContext){
   audioContext=new AudioContextConstructor();
   audioSource=audioContext.createMediaElementSource(audio);
   audioDestination=audioContext.createMediaStreamDestination();
   audioSource.connect(audioContext.destination);
   audioSource.connect(audioDestination);
  }
  await audioContext.resume();
  if(!audioDestination.stream.getAudioTracks().length)throw Error('Aucune piste audio exportable n’a été créée.');
  return audioDestination.stream;
 }
 async function exportVideo(){
  if(exporting)return;
  if(!audioDuration||!state.audioBlob){setStatus('videoExportStatus','Choisis une piste audio lisible avant l’export.',true);return;}
  if(!state.cues.length){setStatus('videoExportStatus','Ajoute les sous-titres dans le script JSON ; importer un SRT directement reste facultatif.',true);return;}
  if(!state.scenes.length){setStatus('videoExportStatus','Ajoute au moins une scène visuelle avant l’export.',true);return;}
  if(state.scenes.some(scene=>scene.type==='image'&&!sceneImages.has(scene.id))){setStatus('videoExportStatus','Une image du montage ne peut pas être lue. Supprime cette scène ou réimporte l’image.',true);return;}
  if(state.timingMode!=='script'&&totalRequestedDuration()>audioDuration+.05){setStatus('videoExportStatus','Les durées des scènes dépassent celle de l’audio. Réduis leur durée avant l’export.',true);return;}
  if(typeof MediaRecorder==='undefined'){setStatus('videoExportStatus','MediaRecorder n’est pas pris en charge par ce navigateur.',true);return;}
  const mimeType=videoMimeType();
  if(!mimeType){setStatus('videoExportStatus','Aucun format vidéo compatible (MP4 ou WebM) n’est disponible dans ce navigateur.',true);return;}
  const audio=$('videoAudio'),canvas=$('videoPreviewCanvas'),chunks=[];
  let stream=null;
  let recorder=null,animation=0,progressTimer=0,recordingError='',exportFailure='',endedHandler=null;
  exporting=true;updateExportAvailability();
  $('videoExportProgress').hidden=false;$('videoExportProgress').value=0;
  $('videoExportResult').hidden=true;$('downloadVideoProject').classList.add('hidden');
  setStatus('videoExportStatus',`Création en cours : 0:00 / ${formatTime(audioDuration)}. Garde cette page ouverte.`);
  try{
   const canvasStream=canvas.captureStream(30),audioStream=await captureAudioStream(audio),audioTracks=audioStream.getAudioTracks();
   if(!audioTracks.length)throw Error('La piste audio ne fournit aucune piste exportable.');
   stream=new MediaStream([...canvasStream.getVideoTracks(),...audioTracks]);
   audio.pause();audio.currentTime=0;renderPreview();
   recorder=new MediaRecorder(stream,{mimeType,videoBitsPerSecond:2200000,audioBitsPerSecond:128000});
   const result=await new Promise((resolve,reject)=>{
    recorder.ondataavailable=event=>{if(event.data?.size)chunks.push(event.data);};
    recorder.onerror=event=>{
     recordingError=`Erreur du navigateur pendant l’enregistrement : ${event.error?.message||'erreur vidéo inconnue'}.`;
     if(recorder.state!=='inactive')recorder.stop();
    };
    recorder.onstop=()=>{
     if(recordingError){reject(Error(recordingError));return;}
     resolve(new Blob(chunks,{type:recorder.mimeType||mimeType}));
    };
    endedHandler=()=>{if(recorder.state!=='inactive')recorder.stop();};
    audio.addEventListener('ended',endedHandler,{once:true});
    const draw=()=>{
     if(recorder.state!=='recording')return;
     renderPreview();
     const progress=Math.min(1,audio.currentTime/audioDuration);
     $('videoExportProgress').value=progress;
     setStatus('videoExportStatus',`Création en cours : ${formatTime(audio.currentTime)} / ${formatTime(audioDuration)}. Garde cette page ouverte.`);
     animation=requestAnimationFrame(draw);
    };
    recorder.start();
    draw();
    progressTimer=setInterval(()=>{
     $('videoExportProgress').value=Math.min(1,audio.currentTime/audioDuration);
    },250);
    audio.play().catch(error=>{
     recordingError=`Impossible de lire la piste pendant l’export : ${error.message}`;
     if(recorder.state!=='inactive')recorder.stop();
    });
   });
   if(!result.size)throw Error('Le fichier vidéo créé est vide.');
   if(outputUrl)URL.revokeObjectURL(outputUrl);
   outputUrl=URL.createObjectURL(result);
   const extension=result.type.includes('mp4')?'mp4':'webm',name=`${safeFileName(state.title||state.audioName)}-video.${extension}`;
   const video=$('videoExportResult'),download=$('downloadVideoProject');
   download.href=outputUrl;download.download=name;download.textContent=`Télécharger la vidéo ${extension.toUpperCase()} · ${(result.size/1048576).toFixed(1)} Mo`;download.classList.remove('hidden');
   await new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>reject(Error('le navigateur ne confirme pas la lecture dans l’aperçu.')),5000);
    video.addEventListener('loadedmetadata',()=>{clearTimeout(timeout);resolve();},{once:true});
    video.addEventListener('error',()=>{clearTimeout(timeout);reject(Error('le navigateur ne peut pas lire la vidéo dans l’aperçu.'));},{once:true});
    video.src=outputUrl;video.hidden=false;video.load();
   });
   $('videoExportProgress').value=1;
   setStatus('videoExportStatus',`Vidéo prête : ${extension.toUpperCase()}, ${state.format==='portrait'?'9:16 vertical':'16:9 horizontal'}, ${formatTime(audioDuration)}. Vérifie l’aperçu puis télécharge le fichier.`);
  }catch(error){
   exportFailure=$('downloadVideoProject').href
    ?`Vidéo créée et téléchargeable, mais aperçu indisponible : ${error.message}`
    :`Impossible de créer la vidéo : ${error.message}`;
   setStatus('videoExportStatus',exportFailure,true);
  }finally{
   cancelAnimationFrame(animation);clearInterval(progressTimer);
   if(endedHandler)audio.removeEventListener('ended',endedHandler);
   if(recorder&&recorder.state!=='inactive')recorder.stop();
   stream?.getTracks().forEach(track=>track.stop());
   audio.pause();exporting=false;$('videoExportProgress').hidden=true;updateExportAvailability();renderPreview();
   if(exportFailure)setStatus('videoExportStatus',exportFailure,true);
  }
 }
 async function handleSrtText(text,name){
  try{
   const cues=parseSrt(text);
   state.srtText=text;state.srtName=name||'sous-titres.srt';state.scriptJson='';state.cues=cues;
   $('videoScriptJson').value='';
   $('videoSrtSource').value=text;
   setStatus('videoSrtInfo',`${state.srtName} · ${cues.length} sous-titres · dernier minutage ${formatTime(Math.max(...cues.map(cue=>cue.end)))}.`);
   renderPreview();updateExportAvailability();scheduleSave();
   return true;
  }catch(error){
   setStatus('videoSrtInfo',`SRT non appliqué : ${error.message}`,true);
   return false;
  }
 }
 function bindEvents(){
  $('videoAudioFile').addEventListener('change',event=>{
   const file=event.target.files[0];if(!file)return;
   if(!file.type.startsWith('audio/')){setStatus('videoAudioInfo','Choisis un fichier audio lisible.',true);return;}
   state.audioName=file.name;setAudioBlob(file,file.name);scheduleSave();
  });
  $('videoAudio').addEventListener('loadedmetadata',()=>{
   const audio=$('videoAudio');
   if(!Number.isFinite(audio.duration)||audio.duration<=0){setStatus('videoAudioInfo','La durée de cette piste audio est invalide.',true);return;}
   audioDuration=audio.duration;rebalanceAutomaticDurations();
   $('videoPreviewSeek').max=String(audioDuration);$('videoPreviewSeek').disabled=false;
   setStatus('videoAudioInfo',`${state.audioName} · durée ${formatTime(audioDuration)}. Le fichier est conservé localement.`);
   renderSceneList();scheduleSave();
  });
  $('videoAudio').addEventListener('error',()=>setStatus('videoAudioInfo','Le navigateur ne peut pas lire ce fichier audio. Essaie un fichier MP3, WAV, M4A ou OGG.',true));
  $('videoAudio').addEventListener('play',()=>{
   $('videoPreviewPlay').textContent='Ⅱ Pause l’aperçu';startPreviewAnimation();
  });
  $('videoAudio').addEventListener('pause',()=>{
   $('videoPreviewPlay').textContent='▶ Lire l’aperçu';cancelAnimationFrame(previewAnimation);previewAnimation=0;renderPreview();
  });
  $('videoAudio').addEventListener('timeupdate',renderPreview);
  $('videoSrtFile').addEventListener('change',async event=>{
   const file=event.target.files[0];if(!file)return;
   try{await handleSrtText(await file.text(),file.name);}
   catch(error){setStatus('videoSrtInfo',`Impossible de lire le fichier SRT : ${error.message}`,true);}
  });
  $('applyVideoSrt').addEventListener('click',()=>handleSrtText($('videoSrtSource').value,state.srtName||'sous-titres-modifies.srt'));
  $('copyVideoPrompt').addEventListener('click',copyPrompt);
  $('loadVideoScript').addEventListener('click',applyVideoScript);
  $('videoVisualPalette').addEventListener('input',()=>{
   state.visualPalette=$('videoVisualPalette').value.trim()||defaultVisualPalette;
   renderVideoImagePrompts();
   clearTimeout(saveTimer);
   saveTimer=setTimeout(()=>saveProject().catch(error=>setStatus('videoProjectStorageStatus',`Sauvegarde locale impossible : ${error.message}`,true)),350);
  });
  $('videoSceneType').addEventListener('change',updateSceneFields);
  $('addVideoScene').addEventListener('click',()=>addScene().catch(error=>setStatus('videoSceneStatus',`Impossible d’ajouter cette scène : ${error.message}`,true)));
  $('videoFormat').addEventListener('change',()=>{setCanvasFormat();scheduleSave();});
  $('videoPreviewPlay').addEventListener('click',()=>{
   const audio=$('videoAudio');
   if(audio.paused)audio.play().catch(error=>setStatus('videoExportStatus',`Impossible de lire l’aperçu audio : ${error.message}`,true));
   else audio.pause();
  });
  $('videoPreviewSeek').addEventListener('input',()=>{
   const audio=$('videoAudio');
   if(audioDuration)audio.currentTime=Math.max(0,Math.min(audioDuration,Number($('videoPreviewSeek').value)||0));
   renderPreview();
  });
  $('exportVideoProject').addEventListener('click',exportVideo);
  window.addEventListener('beforeunload',()=>{
   clearTimeout(saveTimer);
   if(audioUrl)URL.revokeObjectURL(audioUrl);
   for(const url of sceneImageUrls.values())URL.revokeObjectURL(url);
   if(outputUrl)URL.revokeObjectURL(outputUrl);
  });
 }
 async function restoreProject(){
  let project;
  try{project=await readProject();}
  catch(error){setStatus('videoProjectStorageStatus',`Stockage local indisponible : ${error.message}`,true);return;}
  if(!project){setStatus('videoProjectStorageStatus','Le projet et ses médias seront enregistrés localement sur cet appareil.');return;}
  state={audioBlob:project.audioBlob||null,audioName:project.audioName||'',srtName:project.srtName||'',srtText:project.srtText||'',scriptJson:project.scriptJson||'',title:project.title||'',visualPalette:project.visualPalette||defaultVisualPalette,timingMode:project.timingMode==='script'?'script':'manual',cues:Array.isArray(project.cues)?project.cues:[],scenes:Array.isArray(project.scenes)?project.scenes.map(scene=>({...scene,posterStyle:scene.posterStyle||'classic'})):[],format:project.format==='landscape'?'landscape':'portrait'};
  $('videoFormat').value=state.format;
  $('videoVisualPalette').value=state.visualPalette;
  $('videoScriptJson').value=state.scriptJson;
  if(state.audioBlob)setAudioBlob(state.audioBlob,state.audioName);
  if(state.srtText){
   if(!state.cues.length)state.cues=parseSrt(state.srtText);
   $('videoSrtSource').value=state.srtText;
  }
  if(state.cues.length)setStatus('videoSrtInfo',`${state.srtName||'Script enregistré'} · ${state.cues.length} sous-titres restaurés.`);
  if(state.scriptJson)setStatus('videoScriptStatus',`Script restauré : ${state.scenes.length} scènes et ${state.cues.length} sous-titres${state.title?` · ${state.title}`:''}.`);
  for(const scene of state.scenes){
   if(scene.imageBlob){
    try{await loadSceneImage(scene);}
    catch(error){setStatus('videoSceneStatus',`Image de scène indisponible : ${error.message}`,true);}
   }
  }
  setCanvasFormat();renderSceneList();
  setStatus('videoProjectStorageStatus','Projet vidéo restauré depuis le stockage local de cet appareil.');
 }
 function init(){
  bindEvents();updateSceneFields();setCanvasFormat();
  restoreProject().catch(error=>setStatus('videoProjectStorageStatus',`Restauration impossible : ${error.message}`,true));
 }
 if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init,{once:true});else init();
})();
