import { connect } from './cdp.mjs';
const p = await connect();
console.log('view=', await p.ev("document.body.className"));
console.log('title=', await p.ev('document.title'));
p.close();
