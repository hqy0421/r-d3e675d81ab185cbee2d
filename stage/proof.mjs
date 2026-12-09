import { backingSize, fitCrop } from '../plan/layout.mjs';
import { paperPixels, proofSources } from './paper.mjs';
import { PROOF_PIXEL_QUOTA, fitProofGeometry } from './quota.mjs';

export {
  PROOF_PIXEL_QUOTA,
  ProofQuotaError,
  fitProofGeometry,
  scaleCoordinate,
  PROOF_PIXEL_LIMIT,
  PROOF_MAX_PIXELS,
  HANDOFF_PIXEL_QUOTA,
  fitProofScale,
  scaleProofGeometry,
  limitProofGeometry
} from './quota.mjs';

function makeCanvas(slot, density) {
  const canvas = document.createElement('canvas');
  const size = backingSize(slot, density);
  canvas.width = size.width;
  canvas.height = size.height;
  canvas.style.width = slot.w + 'px';
  canvas.style.height = slot.h + 'px';
  canvas.setAttribute('aria-label', slot.label + ' · ' + slot.asset.name);
  return canvas;
}

function placeholder(canvas, missing) {
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  ctx.fillStyle = missing ? '#e9ddd2' : '#dfe4d9';
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = missing ? '#b8a99c' : '#c4cabe';
  const step = Math.max(16, Math.round(w / 30));
  ctx.beginPath();
  for (let x = -h; x < w; x += step) {
    ctx.moveTo(x, h);
    ctx.lineTo(x + h, 0);
  }
  ctx.stroke();
}

export class PressBoard {
  #planes = new Map();

  constructor(host, plan) {
    this.plan = plan;
    this.root = document.createElement('div');
    this.root.className = 'spread';
    this.root.style.width = plan.width + 'px';
    this.root.style.height = plan.height + 'px';
    for (const slot of plan.slots) this.#mount(slot);
    host.replaceChildren(this.root);
  }

  #mount(slot) {
    const wrapper = document.createElement('figure');
    wrapper.style.left = slot.x + 'px';
    wrapper.style.top = slot.y + 'px';
    const canvas = makeCanvas(slot, this.plan.density);
    placeholder(canvas, false);
    const caption = document.createElement('figcaption');
    caption.textContent = slot.label + ' · 等候';
    wrapper.append(canvas, caption);
    this.root.append(wrapper);
    this.#planes.set(slot.key, { canvas, caption, slot, receipt: null });
  }

  print(slot, result) {
    const plane = this.#planes.get(slot.key);
    if (!plane || !this.root.isConnected || !result.image) return null;
    const image = result.image;
    const { canvas, caption } = plane;
    const ctx = canvas.getContext('2d');
    const crop = fitCrop(image.naturalWidth, image.naturalHeight, canvas.width, canvas.height);
    ctx.drawImage(image, crop.x, crop.y, crop.w, crop.h, 0, 0, canvas.width, canvas.height);
    const receipt = {
      run: this.plan.run,
      key: slot.key,
      scene: slot.scene,
      path: result.variant.path,
      digest: result.variant.digest,
      currentSrc: result.sample.currentSrc,
      width: result.variant.width,
      height: result.variant.height,
      rasterWidth: canvas.width,
      rasterHeight: canvas.height,
      naturalWidth: image.naturalWidth,
      naturalHeight: image.naturalHeight,
      crop,
      at: performance.now()
    };
    plane.receipt = receipt;
    caption.textContent = slot.label + ' · ' + slot.asset.name + ' / ' + receipt.width + 'w';
    return receipt;
  }

  markMissing(key) {
    const plane = this.#planes.get(key);
    placeholder(plane.canvas, true);
    plane.caption.textContent = plane.slot.label + ' · 缺片';
    plane.receipt = null;
  }

  plane(key) {
    return this.#planes.get(key);
  }
}

export function proofGeometry(plan) {
  const scale = plan.density;
  const width = Math.round(plan.width * scale);
  const height = Math.round(plan.height * scale);
  const cuts = plan.slots.filter(slot => slot.required).map(slot => {
    const left = Math.round(slot.x * scale);
    const top = Math.round(slot.y * scale);
    return {
      key: slot.key,
      left,
      top,
      width: Math.round((slot.x + slot.w) * scale) - left,
      height: Math.round((slot.y + slot.h) * scale) - top
    };
  });
  const bottom = Math.max(...cuts.map(cut => cut.top + cut.height));
  return { width, height: Math.min(height, bottom), cuts };
}

export function composeProof(board, edition, quota = PROOF_PIXEL_QUOTA) {
  const baseGeometry = proofGeometry(board.plan);
  // 额度不足会在这里抛 ProofQuotaError：此时尚未创建导出画布、
  // 未编码 PNG、未触发下载，也不会触碰画板上的任何画布。
  const geometry = fitProofGeometry(baseGeometry, quota);
  // 用缩印后的切点取画板上已提交的画布；proofSources 只核对回执，
  // drawImage 读取画布不会改动正在查看的画板，也不会重新请求底片。
  const sources = proofSources(board, edition, geometry.cuts);
  const sheet = document.createElement('canvas');
  sheet.width = geometry.width;
  sheet.height = geometry.height;
  const context = sheet.getContext('2d');
  context.fillStyle = '#f4f0e6';
  context.fillRect(0, 0, sheet.width, sheet.height);
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  const tiles = [];
  for (const cut of sources) {
    context.drawImage(cut.canvas, cut.left, cut.top, cut.width, cut.height);
    tiles.push(cut.source);
  }
  return { sheet, tiles, pixels: paperPixels(geometry, sources), geometry, baseGeometry };
}

export function proofBlob(sheet) {
  return new Promise((resolve, reject) => {
    sheet.toBlob(blob => {
      if (blob) resolve(blob);
      else reject(new Error('PNG 留样失败'));
    }, 'image/png');
  });
}

export async function downloadProof(board, edition, isCurrent, quota = PROOF_PIXEL_QUOTA) {
  const { sheet, tiles, pixels, geometry } = composeProof(board, edition, quota);
  const blob = await proofBlob(sheet);
  if (!edition.canProof || !isCurrent()) throw new Error('留样轮次已切换');
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'image-proof-' + edition.run + '.png';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  return {
    bytes: blob.size,
    width: sheet.width,
    height: sheet.height,
    tiles,
    pixels,
    quota: geometry.quota,
    scale: geometry.scale,
    scaled: geometry.scaled
  };
}
