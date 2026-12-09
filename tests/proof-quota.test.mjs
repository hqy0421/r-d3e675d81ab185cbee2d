import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { indexCatalog } from '../plan/catalog.mjs';
import { createPlan } from '../plan/settings.mjs';
import {
  proofGeometry,
  fitProofGeometry as fitFromProof,
  PROOF_PIXEL_QUOTA as quotaFromProof,
  ProofQuotaError as ErrorFromProof,
  scaleProofGeometry,
  fitProofScale,
  limitProofGeometry,
  HANDOFF_PIXEL_QUOTA
} from '../stage/proof.mjs';
import {
  PROOF_PIXEL_QUOTA,
  ProofQuotaError,
  fitProofGeometry
} from '../stage/quota.mjs';

const catalog = indexCatalog(JSON.parse(await readFile(new URL('../.build/catalog.json', import.meta.url))));

function assertGeometryInvariants(geometry, quota, label) {
  assert.ok(geometry.width >= 1 && geometry.height >= 1, label + ': sheet has positive size');
  assert.ok(geometry.width * geometry.height <= quota,
    label + `: PNG pixels ${geometry.width}×${geometry.height} exceed quota ${quota}`);
  for (const cut of geometry.cuts) {
    assert.ok(cut.width >= 1 && cut.height >= 1, label + `: cut ${cut.key} keeps one pixel`);
    assert.ok(cut.left >= 0 && cut.top >= 0, label + `: cut ${cut.key} origin non-negative`);
    assert.ok(cut.left + cut.width <= geometry.width,
      label + `: cut ${cut.key} stays within sheet width`);
    assert.ok(cut.top + cut.height <= geometry.height,
      label + `: cut ${cut.key} stays within sheet height`);
  }
  for (let i = 0; i < geometry.cuts.length; i += 1) {
    for (let j = i + 1; j < geometry.cuts.length; j += 1) {
      const a = geometry.cuts[i];
      const b = geometry.cuts[j];
      const overlapW = Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left);
      const overlapH = Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top);
      assert.ok(!(overlapW > 0 && overlapH > 0),
        label + `: cuts ${a.key} and ${b.key} overlap by ${overlapW}×${overlapH}`);
    }
  }
}

test('the handoff quota is a documented positive integer cap', () => {
  assert.equal(PROOF_PIXEL_QUOTA, 2_000_000);
  assert.equal(quotaFromProof, PROOF_PIXEL_QUOTA);
  assert.equal(HANDOFF_PIXEL_QUOTA, PROOF_PIXEL_QUOTA);
  assert.equal(fitFromProof, fitProofGeometry);
  assert.equal(scaleProofGeometry, fitProofGeometry);
  assert.equal(fitProofScale, fitProofGeometry);
  assert.equal(limitProofGeometry, fitProofGeometry);
  assert.equal(ErrorFromProof, ProofQuotaError);
});

test('geometry inside the quota is returned unchanged and never scaled', () => {
  const plan = createPlan(
    { spread: 'feature', lead: 'estuary', line: 'clear', parallel: 2, width: 300 },
    catalog, 1200, 1, 'quota-test'
  );
  const base = proofGeometry(plan);
  assert.equal(base.width * base.height, 64500);
  const snapshot = JSON.stringify(base);
  const fitted = fitProofGeometry(base);
  assert.equal(fitted.scaled, false);
  assert.equal(fitted.scale, 1);
  assert.equal(fitted.width, base.width);
  assert.equal(fitted.height, base.height);
  assert.deepEqual(fitted.cuts, base.cuts);
  assert.equal(JSON.stringify(base), snapshot, 'input geometry must not be mutated');
});

test('all real spreads, widths and DPRs fit the shipped quota with coherent cuts', () => {
  for (const spread of ['feature', 'strip', 'proof']) {
    for (const width of [256, 300, 352, 420, 640, 700, 880]) {
      for (const density of [1, 1.25, 1.5, 2, 2.25, 3]) {
        const plan = createPlan(
          { spread, lead: 'estuary', line: 'clear', parallel: 2, width },
          catalog, 1200, density, 'quota-matrix'
        );
        const base = proofGeometry(plan);
        const fitted = fitProofGeometry(base, PROOF_PIXEL_QUOTA);
        const label = `${spread} w${width} dpr${density}`;
        assert.equal(fitted.cuts.length, base.cuts.length, label + ': every required cell survives');
        assertGeometryInvariants(fitted, PROOF_PIXEL_QUOTA, label);
        assert.ok(fitted.scale <= 1 + 1e-12, label + ': scale never enlarges');
        if (base.width * base.height <= PROOF_PIXEL_QUOTA) {
          assert.equal(fitted.scaled, false, label + ': no scaling when already within quota');
        } else {
          assert.equal(fitted.scaled, true, label + ': scaling applied over quota');
          assert.ok(fitted.scale < 1, label + ': scale is a reduction');
          // Uniform scaling keeps the sheet aspect within one rounding step.
          const baseAspect = base.width / base.height;
          const outAspect = fitted.width / fitted.height;
          assert.ok(Math.abs(outAspect - baseAspect) < 0.02,
            label + `: aspect drifted ${baseAspect} -> ${outAspect}`);
        }
      }
    }
  }
});

test('adjacent odd-width edge-sharing cells keep shared boundaries and never overlap', () => {
  // Two odd widths (51 and 50) share the boundary at x=51; the sheet is 101 wide.
  const odd = {
    width: 101,
    height: 40,
    cuts: [
      { key: 'west', left: 0, top: 0, width: 51, height: 40 },
      { key: 'east', left: 51, top: 0, width: 50, height: 40 }
    ]
  };
  for (const quota of [1000, 300, 100, 50, 10, 3, 2]) {
    const fitted = fitProofGeometry(odd, quota);
    assertGeometryInvariants(fitted, quota, `odd adjacent q=${quota}`);
    const [west, east] = fitted.cuts;
    assert.equal(west.left + west.width, east.left,
      `q=${quota}: shared odd boundary must map to one coordinate (no seam/overlap)`);
    assert.equal(west.top, east.top);
    assert.equal(west.top + west.height, east.top + east.height);
  }
  // At quota 2 the two cells each get exactly one pixel and stay side by side.
  const tiny = fitProofGeometry(odd, 2);
  assert.deepEqual([tiny.width, tiny.height], [2, 1]);
  assert.deepEqual(tiny.cuts.map(c => [c.left, c.top, c.width, c.height]),
    [[0, 0, 1, 1], [1, 0, 1, 1]]);
});

test('fractional DPR geometry survives aggressive quotas with endpoint coherence', () => {
  const plan = createPlan(
    { spread: 'feature', lead: 'estuary', line: 'clear', parallel: 2, width: 300 },
    catalog, 1200, 1.25, 'fractional-dpr'
  );
  const base = proofGeometry(plan);
  assert.deepEqual(base.cuts.map(c => c.key), ['lead', 'inset']);
  for (const quota of [5000, 1000, 200, 100, 10]) {
    const fitted = fitProofGeometry(base, quota);
    assertGeometryInvariants(fitted, quota, `fractional dpr q=${quota}`);
    // Row separation stays ordered after the common endpoint mapping.
    const [lead, inset] = fitted.cuts;
    assert.ok(lead.top + lead.height <= inset.top, 'rows must not cross after scaling');
  }
  assert.throws(() => fitProofGeometry(base, 2), error => {
    assert.ok(error instanceof ProofQuotaError);
    assert.match(error.message, /额度/);
    assert.equal(error.quota, 2);
    return true;
  });
});

test('quota smaller than the required cell count rejects with a typed error', () => {
  const twoCells = {
    width: 300,
    height: 215,
    cuts: [
      { key: 'lead', left: 0, top: 0, width: 300, height: 128 },
      { key: 'inset', left: 0, top: 136, width: 146, height: 79 }
    ]
  };
  const snapshot = JSON.stringify(twoCells);
  assert.throws(() => fitProofGeometry(twoCells, 1), ProofQuotaError);
  assert.throws(() => fitProofGeometry(twoCells, 1), /连 2 个必需格各保留 1 像素都不够/);
  assert.equal(JSON.stringify(twoCells), snapshot, 'rejection must not alter the geometry');
  assert.throws(() => fitProofGeometry({ width: 10, height: 10, cuts: [] }, 100),
    /没有必需图格/);
  assert.throws(() => fitProofGeometry({ width: 10, height: 10, cuts: [{}] }, 0),
    ProofQuotaError);
});

test('quota that cannot preserve a cell row rejects instead of emitting zero-size cuts', () => {
  // Budget 2 pixels for a tall two-row sheet: the second row cannot keep a pixel.
  const stacked = {
    width: 300,
    height: 215,
    cuts: [
      { key: 'lead', left: 0, top: 0, width: 300, height: 128 },
      { key: 'inset', left: 0, top: 136, width: 146, height: 79 }
    ]
  };
  assert.throws(() => fitProofGeometry(stacked, 2), /无法让必需格「inset」保留至少 1 像素/);
});

test('fitting is deterministic for repeated calls', () => {
  const geometry = {
    width: 1980,
    height: 1071,
    cuts: [{ key: 'full', left: 0, top: 0, width: 1980, height: 1071 }]
  };
  const first = JSON.stringify(fitProofGeometry(geometry, PROOF_PIXEL_QUOTA));
  const second = JSON.stringify(fitProofGeometry(geometry, PROOF_PIXEL_QUOTA));
  assert.equal(first, second);
  const fitted = fitProofGeometry(geometry, PROOF_PIXEL_QUOTA);
  assert.ok(fitted.width * fitted.height <= PROOF_PIXEL_QUOTA);
  assert.ok(fitted.scale > 0 && fitted.scale < 1);
});
