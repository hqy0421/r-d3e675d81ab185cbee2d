// 首屏留样 PNG 的交接像素额度与统一缩印几何。
//
// 导出的 PNG 是一张整数宽高的位图，硬约束是 width * height <= quota。
// 超额时对整张画板几何使用同一个缩放因子；坐标按端点统一映射，
// 而不是把每个格子的位置和宽高各自四舍五入，这样相邻奇数宽格子、
// 分数 DPR 产生的取整误差不会在缩印后变成新漏缝或叠像。

export const PROOF_PIXEL_QUOTA = 2_000_000;

export class ProofQuotaError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'ProofQuotaError';
    this.quota = Number.isFinite(details.quota) ? details.quota : null;
    this.required = Number.isInteger(details.required) ? details.required : null;
    this.key = details.key ?? '';
  }
}

const BINARY_ITERATIONS = 72;

// 与 stage/proof.mjs 的 proofGeometry 相同的端点取整约定
// （Math.round 为正数的四舍五入）。对端点做映射后再求宽高，
// 共享边界会落到同一个整数坐标，映射单调不减，因此不会产生交叉。
export function scaleCoordinate(value, factor) {
  return Math.round(value * factor);
}

function cloneCuts(cuts) {
  return cuts.map(cut => ({ ...cut }));
}

/**
 * 把 proofGeometry() 的整数几何适配到像素额度内。
 *
 * 返回 { width, height, cuts, scale, scaled, quota }：
 * - 原几何已在额度内时原样返回（scale = 1, scaled = false）；
 * - 否则求最大的统一因子，使取整后的 PNG 宽乘高仍不超过 quota，
 *   并把每个必需格的端点按同一因子映射；
 * - 额度连每个必需格一个输出像素都给不了（或映射后某格宽/高为 0）
 *   时抛 ProofQuotaError，调用方应取消下载且不得改动原画板。
 */
export function fitProofGeometry(geometry, quota = PROOF_PIXEL_QUOTA) {
  if (!geometry || !Number.isInteger(geometry.width) || !Number.isInteger(geometry.height)
      || geometry.width <= 0 || geometry.height <= 0) {
    throw new RangeError('proof geometry requires positive integer width and height');
  }
  const cuts = Array.isArray(geometry.cuts) ? geometry.cuts : [];
  const q = Number(quota);
  if (!Number.isFinite(q) || q < 1) {
    throw new ProofQuotaError('交接像素额度无效，无法保存首屏 PNG', { quota });
  }
  if (cuts.length === 0) {
    throw new ProofQuotaError('首屏没有必需图格，无法保存留样', { quota: q, required: 0 });
  }
  // 各必需格在输出中互不重叠，每个至少占 1 个像素，
  // 所以额度小于必需格数时在几何上就不可能满足要求。
  if (q < cuts.length) {
    throw new ProofQuotaError(
      `交接像素额度 ${q} 连 ${cuts.length} 个必需格各保留 1 像素都不够，已取消本次下载`,
      { quota: q, required: cuts.length }
    );
  }

  const width = geometry.width;
  const height = geometry.height;
  if (width * height <= q) {
    return {
      width, height, cuts: cloneCuts(cuts), scale: 1, factor: 1, scaled: false, quota: q
    };
  }

  // 二分求最大统一因子：判定使用最终的端点取整结果，
  // 因而返回几何的 width * height 被严格保证不超过 quota。
  let low = 0;
  let high = 1;
  for (let iteration = 0; iteration < BINARY_ITERATIONS; iteration += 1) {
    const mid = (low + high) / 2;
    const outWidth = scaleCoordinate(width, mid);
    const outHeight = scaleCoordinate(height, mid);
    if (outWidth * outHeight <= q) low = mid;
    else high = mid;
  }
  const scale = low;
  const outWidth = scaleCoordinate(width, scale);
  const outHeight = scaleCoordinate(height, scale);
  if (outWidth < 1 || outHeight < 1) {
    throw new ProofQuotaError(
      `交接像素额度 ${q} 不足以生成宽高均非零的留样 PNG，已取消本次下载`,
      { quota: q, required: cuts.length }
    );
  }

  const fittedCuts = cuts.map(cut => {
    const left = scaleCoordinate(cut.left, scale);
    const top = scaleCoordinate(cut.top, scale);
    const right = scaleCoordinate(cut.left + cut.width, scale);
    const bottom = scaleCoordinate(cut.top + cut.height, scale);
    return {
      key: cut.key,
      left,
      top,
      width: right - left,
      height: bottom - top
    };
  });

  const starved = fittedCuts.find(cut => cut.width < 1 || cut.height < 1);
  if (starved) {
    throw new ProofQuotaError(
      `交接像素额度 ${q} 无法让必需格「${starved.key}」保留至少 1 像素，已取消本次下载`,
      { quota: q, required: cuts.length, key: starved.key }
    );
  }

  return {
    width: outWidth,
    height: outHeight,
    cuts: fittedCuts,
    scale,
    factor: scale,
    scaled: true,
    quota: q
  };
}

// 同一规则的语义别名，便于按不同术语引用额度适配入口。
export const PROOF_PIXEL_LIMIT = PROOF_PIXEL_QUOTA;
export const PROOF_MAX_PIXELS = PROOF_PIXEL_QUOTA;
export const HANDOFF_PIXEL_QUOTA = PROOF_PIXEL_QUOTA;
export const fitProofScale = fitProofGeometry;
export const scaleProofGeometry = fitProofGeometry;
export const limitProofGeometry = fitProofGeometry;
