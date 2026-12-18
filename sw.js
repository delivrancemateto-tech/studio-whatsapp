const CACHE='studio-whatsapp-v215';
const FILES=['./','./index.html','./sound-bank.css?v=19','./sound-bank.js?v=18','./video-editor.css?v=5','./video-editor.js?v=14','./manifest.webmanifest?v=2','./icon.svg','./icon-192.png','./icon-512.png','./icon-maskable-512.png','./bible-verses.json','./versets-b.json','./modele-bible.jpg','./assets_images/logo-tdg.png','./assets_images/cadre-tdg-dore.png','./assets_images/cadre-tdg-ciel.png','./assets_images/cadre-tdg-trone.png','./vendor/mediabunny.min.cjs','./vendor/html2canvas.min.js'];

self.addEventListener('install',event=>event.waitUntil((async()=>{
	const cache=await caches.open(CACHE);
	await cache.addAll(FILES);
	await self.skipWaiting();
})()));

self.addEventListener('activate',event=>event.waitUntil((async()=>{
	const keys=await caches.keys();
	await Promise.all(keys.filter(key=>key.startsWith('studio-whatsapp-')&&key!==CACHE).map(key=>caches.delete(key)));
	await self.clients.claim();
})()));

self.addEventListener('fetch',event=>{
	const request=event.request;
	if(request.method!=='GET'||new URL(request.url).origin!==self.location.origin)return;
	const isNavigation=request.mode==='navigate';

	event.respondWith((async()=>{
		if(isNavigation){
			try{
				const response=await fetch(request);
				if(response.ok){const cache=await caches.open(CACHE);await cache.put(request,response.clone());}
				return response;
			}catch{
				return(await caches.match(request))||(await caches.match('./index.html'))||Response.error();
			}
		}

		const cached=await caches.match(request);
		if(cached)return cached;
		try{
			const response=await fetch(request);
			if(response.ok){const cache=await caches.open(CACHE);await cache.put(request,response.clone());}
			return response;
		}catch{return Response.error();}
	})());
});
