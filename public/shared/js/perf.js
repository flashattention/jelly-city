// 휴대폰 성능: 해상도를 낮춰 시작하고, 느리면 더 낮추고, 여유가 생기면 되돌린다 (PC 는 그대로)
export const isPhone = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
const STEPS = [1.5, 1.25, 1, 0.85];
// o.steps: 휴대폰 해상도 단계(높은 것부터) · o.start: 시작 단계 번호 (드림 러너는 더 선명하게)
// 돌려주는 조종기 set(o): 단계만 바꿔 다시 시작 (드림 러너 고화질 단추) — PC 는 아무 일도 안 한다
export function autoRes(renderer, pcMax = 2, o = {}) {
  const dpr = devicePixelRatio || 1;
  if (!isPhone) { renderer.setPixelRatio(Math.min(pcMax, dpr)); return { set() {} }; }
  let levels, i, sum = 0, n = 0, last = performance.now(), goodT = 0, ups = 0;
  const set = (q) => {
    const ST = q.steps || STEPS;
    levels = ST.filter((v) => v < dpr).length ? [...new Set(ST.map((v) => Math.min(v, dpr)))] : [dpr];
    i = Math.min(q.start || 0, levels.length - 1); sum = 0; n = 0; goodT = 0; ups = 0;
    renderer.setPixelRatio(levels[i]);
  };
  set(o);
  const loop = (now) => {
    requestAnimationFrame(loop);
    const ms = now - last; last = now;
    if (ms > 250) { sum = 0; n = 0; return; } // 탭을 내렸다 돌아옴
    sum += ms; n++;
    if (sum < 1500) return;
    const avg = sum / n; sum = 0; n = 0;
    if (avg > 24 && i < levels.length - 1) { renderer.setPixelRatio(levels[++i]); goodT = 0; return; }
    // 다시 올리는 건 드물게: 오르내리며 화면이 흔들리지 않게
    goodT = avg < 18 ? goodT + 1 : 0;
    if (goodT >= 8 && i > 0 && ups < 2) { renderer.setPixelRatio(levels[--i]); goodT = 0; ups++; }
  };
  requestAnimationFrame(loop);
  return { set };
}
