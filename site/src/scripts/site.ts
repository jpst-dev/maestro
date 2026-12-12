// Comportamento da página: linhas de regência animadas, lista de sessões ao vivo,
// história em rolagem e animações de entrada. Tudo desliga com "reduzir movimento".
import { sessoes as base, trabalhando, pedidos, type Estado } from "../data/sessoes";

const sessoes = base.map((s) => ({ ...s }));
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

// navegação
const nav = document.getElementById('nav')!;
addEventListener('scroll', () => nav.classList.toggle('sc', scrollY > 8), {passive:true});

// botão baixar: destaca o sistema de quem visita
const ua = navigator.userAgent;
const os = /Windows/.test(ua) ? 'win' : /Mac/.test(ua) ? 'mac' : /Linux/.test(ua) ? 'lin' : '';
const names: Record<string, string> = {win:'Windows', mac:'macOS', lin:'Linux'};
if (os) {
  document.querySelectorAll('.btn.dl').forEach(b => b.textContent = 'Baixar para ' + names[os]);
  const card = document.querySelector('.os[data-os="' + os + '"]');
  if (card) { card.classList.add('me'); card.querySelector('h3')!.insertAdjacentHTML('beforeend', '<span class="tag">seu sistema</span>'); }
}

// linhas de regência
const svg = document.getElementById('waves') as unknown as SVGSVGElement;
const lines = [
  {y:.95, a:.08, k:2.1, s:.35, p:0, o:.34, w:3, r:.62},
  {y:.97, a:.07, k:1.6, s:.27, p:1.7, o:.18, w:2, r:.5},
  {y:.93, a:.1,  k:1.2, s:.21, p:3.1, o:.12, w:2, r:.72},
  {y:.99, a:.05, k:2.8, s:.44, p:4.4, o:.08, w:1.5, r:.4}
];
svg.innerHTML = lines.map(l => `<path pathLength="1" stroke-opacity="${l.o}" stroke-width="${l.w}"/>`).join('') + '<circle r="9" fill="#f5b14c"/><circle r="9" fill="none" stroke="#f5b14c" stroke-opacity=".5" id="halo"/>';
const paths = [...svg.querySelectorAll('path')];
const dot = svg.querySelector('circle')!;
const halo = document.getElementById('halo')!;
let W = 0, H = 0, t0 = performance.now(), heroOn = true;
const size = () => { W = svg.clientWidth; H = svg.clientHeight; svg.setAttribute('viewBox', `0 0 ${W} ${H}`); };
const yAt = (l: (typeof lines)[number], x: number, t: number) => {
  const u = Math.max(0, Math.min(1, x / W));
  const env = .15 + .85 * u;
  return H * (l.y - l.r * Math.pow(u, 2.4) - l.a * env * Math.sin(u * Math.PI * l.k + t * l.s + l.p));
};
const frame = (now: number): void => {
  const t = reduce ? 0 : (now - t0) / 1000;
  lines.forEach((l, i) => {
    let d = '';
    for (let x = -20; x <= W + 20; x += 16) d += (x < 0 ? 'M' : 'L') + x.toFixed(1) + ' ' + yAt(l, x, t).toFixed(1);
    paths[i].setAttribute('d', d);
  });
  const u = ((t * .06) % 1.25);
  const x = Math.min(u, 1) * W;
  const y = yAt(lines[0], x, t);
  dot.setAttribute('cx', String(x)); dot.setAttribute('cy', String(y));
  halo.setAttribute('cx', String(x)); halo.setAttribute('cy', String(y));
  halo.setAttribute('r', String(9 + (t * 14 % 18))); halo.setAttribute('stroke-opacity', (.5 - (t * 14 % 18) / 36).toFixed(2));
  if (!reduce && heroOn) requestAnimationFrame(frame);
};
size();
const ro = new ResizeObserver(() => { size(); if (reduce || !heroOn) frame(performance.now()); });
ro.observe(svg);
const heroObs = new IntersectionObserver(([e]) => { const was = heroOn; heroOn = e.isIntersecting; if (heroOn && !was) requestAnimationFrame(frame); });
heroObs.observe(svg);
requestAnimationFrame(frame);

// inclinação do print com o mouse
const shot = document.getElementById('shot')!;
if (!reduce && matchMedia('(min-width: 901px)').matches) {
  document.querySelector('.hero')!.addEventListener('mousemove', (ev) => {
    const e = ev as MouseEvent;
    const r = shot.getBoundingClientRect();
    const dx = (e.clientX - (r.left + r.width / 2)) / innerWidth, dy = (e.clientY - (r.top + r.height / 2)) / innerHeight;
    shot.style.transform = `rotateY(${-14 + dx * 10}deg) rotateX(${6 - dy * 8}deg) translateX(40px)`;
  });
}

// orquestra ao vivo
const rows = document.getElementById('rows')!;
const cnt = document.getElementById('cnt')!;
const icon = (st: Estado) => st === 'work' ? '<span class="spin"></span>' : st === 'att' ? '<span class="q">?</span>' : '<span class="ok">✓</span>';
const render = () => {
  rows.innerHTML = sessoes.map((x, i) => `<div class="row ${x.estado === 'att' ? 'att' : ''}" data-i="${i}" ${x.estado === 'att' ? 'role="button" tabindex="0"' : ''}><span class="sig" style="background:${x.cor}">${x.sigla}</span><div><div class="rt">${x.titulo}</div><div class="rs">${x.msg}</div></div><span class="st">${icon(x.estado)}</span></div>`).join('');
  const n = sessoes.filter(x => x.estado === 'att').length;
  const txt = n ? `● ${n} ${n > 1 ? 'precisam' : 'precisa'} de você` : 'Tudo andando';
  if (cnt.textContent !== txt) { cnt.textContent = txt; cnt.classList.add('bump'); setTimeout(() => cnt.classList.remove('bump'), 300); }
};
const pick = (a: string[]) => a[Math.floor(Math.random() * a.length)];
const answer = (i: number) => { sessoes[i].estado = 'work'; sessoes[i].msg = 'Você respondeu · continuando'; render(); };
rows.addEventListener('click', (e) => { const r = (e.target as HTMLElement).closest<HTMLElement>('.row.att'); if (r) answer(+r.dataset.i!); });
rows.addEventListener('keydown', (e) => { const r = (e.target as HTMLElement).closest<HTMLElement>('.row.att'); if (r && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); answer(+r.dataset.i!); } });
const tick = () => {
  const i = Math.floor(Math.random() * sessoes.length), x = sessoes[i];
  const natt = sessoes.filter(s => s.estado === 'att').length;
  if (x.estado === 'work') { if (Math.random() < .45 && natt < 3) { x.estado = 'att'; x.msg = pick(pedidos); } else if (Math.random() < .5) { x.estado = 'done'; x.msg = 'Terminou · pronto para revisão'; } else x.msg = pick(trabalhando); }
  else if (x.estado === 'done') { x.estado = 'work'; x.msg = pick(trabalhando); }
  else if (natt > 2) { x.estado = 'work'; x.msg = 'Respondido · continuando'; }
  render();
};
render();
if (!reduce) setInterval(tick, 1800);

// história em rolagem
const steps = [...document.querySelectorAll<HTMLElement>('.step')];
const imgs = [...document.querySelectorAll('#frame img')];
const stepObs = new IntersectionObserver(es => es.forEach(e => {
  if (!e.isIntersecting) return;
  const i = +(e.target as HTMLElement).dataset.i!;
  steps.forEach((s, j) => s.classList.toggle('on', j === i));
  imgs.forEach((m, j) => m.classList.toggle('on', j === i));
}), {rootMargin: '-45% 0px -45% 0px'});
steps.forEach(s => stepObs.observe(s));
steps[0].classList.add('on');

// aparecer ao rolar
const rvObs = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { e.target.classList.add('in'); rvObs.unobserve(e.target); } }), {threshold: .15});
document.querySelectorAll<HTMLElement>('.rv, #fin').forEach((el, i) => { el.style.transitionDelay = (el.classList.contains('rv') ? (i % 4) * 70 : 0) + 'ms'; rvObs.observe(el); });