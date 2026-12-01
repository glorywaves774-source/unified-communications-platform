/**
 * Spatial UI: cards marked .tilt lean towards the pointer, and the home-page orbit shifts in
 * depth with it. Mouse/pen only (no effect on touch), and nothing at all for "reduce motion".
 */
export function initSpatial(): () => void {
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  if (!reduce || reduce.matches || !window.matchMedia('(hover: hover)').matches) return () => {};
  let current: HTMLElement | null = null; let frame = 0;
  const reset = (el: HTMLElement) => { el.classList.remove('tilt-on'); el.style.removeProperty('--rx'); el.style.removeProperty('--ry'); el.style.removeProperty('--gx'); el.style.removeProperty('--gy'); };
  const move = (e: PointerEvent) => {
    if (e.pointerType === 'touch') return;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      const el = (e.target as Element | null)?.closest?.('.tilt') as HTMLElement | null;
      if (current && current !== el) reset(current);
      current = el;
      if (el) {
        const r = el.getBoundingClientRect(); const x = (e.clientX - r.left) / r.width - .5; const y = (e.clientY - r.top) / r.height - .5;
        const max = Number(el.dataset.tilt || 6);
        el.classList.add('tilt-on');
        el.style.setProperty('--rx', `${(-y * max).toFixed(2)}deg`); el.style.setProperty('--ry', `${(x * max).toFixed(2)}deg`);
        el.style.setProperty('--gx', `${((x + .5) * 100).toFixed(1)}%`); el.style.setProperty('--gy', `${((y + .5) * 100).toFixed(1)}%`);
      }
      const hero = document.querySelector<HTMLElement>('.hero');
      if (hero) {
        const r = hero.getBoundingClientRect();
        if (e.clientY >= r.top && e.clientY <= r.bottom) {
          hero.style.setProperty('--px', ((e.clientX - r.left) / r.width - .5).toFixed(3));
          hero.style.setProperty('--py', ((e.clientY - r.top) / r.height - .5).toFixed(3));
        }
      }
    });
  };
  const leave = () => { if (current) reset(current); current = null; };
  document.addEventListener('pointermove', move, { passive: true });
  document.addEventListener('pointerleave', leave);
  return () => { document.removeEventListener('pointermove', move); document.removeEventListener('pointerleave', leave); cancelAnimationFrame(frame); };
}
