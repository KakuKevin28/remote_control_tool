const list = await (await fetch('http://127.0.0.1:9222/json/list')).json();
console.log(JSON.stringify(list.filter(x=>x.type==='page').map(x=>({url:x.url,title:x.title})),null,1));