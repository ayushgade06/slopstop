import { createServer } from 'node:http';
import { search } from './search.js';

const items = ['apple', 'banana', 'cherry', 'grapefruit', 'kiwi', 'mango', 'papaya', 'raspberry'];
const page = `<!doctype html><meta charset="utf-8"><title>acme search</title>
<input id="q" placeholder="Search fruit" autofocus><ul id="r"></ul>
<script>
const q = document.getElementById('q'), r = document.getElementById('r');
q.oninput = async () => {
  const res = await fetch('/api/search?q=' + encodeURIComponent(q.value));
  r.innerHTML = (await res.json()).map((x) => '<li>' + x + '</li>').join('');
};
q.oninput();
</script>`;

createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/api/search') {
    res.setHeader('content-type', 'application/json');
    return res.end(JSON.stringify(search(items, url.searchParams.get('q') ?? '')));
  }
  res.setHeader('content-type', 'text/html');
  res.end(page);
}).listen(5173, () => console.log('acme-search on http://localhost:5173'));
