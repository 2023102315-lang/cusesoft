import { esc } from './ui.js';
export function tutorialMarkup(rawUrl, name = 'Instrucciones') {
  if (!rawUrl) return '';
  let url; try { url = new URL(rawUrl); } catch { return ''; }
  if (url.protocol !== 'https:') return '';
  const host = url.hostname.replace(/^www\./, '');
  let embed = '';
  if (['youtube.com','m.youtube.com','youtu.be','youtube-nocookie.com'].includes(host)) {
    const parts = url.pathname.split('/').filter(Boolean);
    const id = host === 'youtu.be' ? parts[0] : url.searchParams.get('v') || (['embed','shorts','live'].includes(parts[0]) ? parts[1] : '');
    if (/^[a-zA-Z0-9_-]{11}$/.test(id || '')) embed = 'https://www.youtube-nocookie.com/embed/' + id;
  } else if (host === 'vimeo.com' && /^\/\d+$/.test(url.pathname)) embed = 'https://player.vimeo.com/video' + url.pathname;
  const player = embed ? '<iframe src="' + esc(embed) + '" title="' + esc(name) + '" loading="lazy" allow="fullscreen; picture-in-picture; encrypted-media" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>'
    : /\.(mp4|webm)$/i.test(url.pathname) ? '<video controls preload="none" playsinline src="' + esc(url.href) + '"></video>' : '';
  return player ? '<details class="tutorial-player"><summary>Ver video de instrucciones · ' + esc(name) + '</summary><div class="tutorial-screen">' + player + '</div></details>' : '<a class="btn btn-ghost" href="' + esc(url.href) + '">Ver instrucciones</a>';
}
