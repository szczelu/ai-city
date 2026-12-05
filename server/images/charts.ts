import crypto from 'node:crypto';
import * as vega from 'vega';
import * as vl from 'vega-lite';
import { Resvg } from '@resvg/resvg-js';
import { env, imagesConfig } from '../config.ts';
import { getDb, nowIso } from '../db/db.ts';
import { warsawDate } from '../core/time.ts';
import { safeWriteBytes, safeWriteFile } from '../security/pathGuard.ts';

/**
 * Wykresy rysowane KODEM (Vega-Lite → SVG/PNG), nie modelem obrazkowym: liczby są dokładne.
 * Agent podaje dane i typ wykresu — nie pisze kodu, więc nie ma tu żadnego wykonywania programów od agenta.
 */
export type ChartType = 'bar' | 'horizontal_bar' | 'line' | 'area' | 'pie';
export interface ChartInput {
  name: string; title: string; chart_type: ChartType;
  data: { label: string; value: number; series?: string }[];
  x_label: string; y_label: string; unit: string; source: string;
}

// Polskie formatowanie liczb: 1 234,5
vega.formatLocale({ decimal: ',', thousands: ' ', grouping: [3], currency: ['', ' zł'] });

function buildSpec(c: ChartInput): vl.TopLevelSpec {
  const cfg = imagesConfig().charts;
  const hasSeries = c.data.some((d) => d.series);
  const valueTitle = c.y_label + (c.unit ? ` (${c.unit})` : '');
  const color = hasSeries ? { field: 'series', type: 'nominal' as const, title: null } : undefined;
  const base = {
    $schema: 'https://vega.github.io/schema/vega-lite/v5.json',
    width: cfg.width, height: cfg.height, background: cfg.background, padding: 24,
    title: { text: c.title, subtitle: `Źródło: ${c.source}`, anchor: 'start' as const, fontSize: 20, subtitleColor: '#666' },
    data: { values: c.data },
    config: { font: 'DejaVu Sans', range: { category: cfg.colors }, axis: { labelFontSize: 12, titleFontSize: 13 }, view: { stroke: null } },
  };
  const order = { sort: null };
  switch (c.chart_type) {
    case 'pie':
      return { ...base, mark: { type: 'arc', innerRadius: 60, tooltip: true },
        encoding: { theta: { field: 'value', type: 'quantitative', stack: true }, color: { field: 'label', type: 'nominal', title: null, ...order } } } as vl.TopLevelSpec;
    case 'horizontal_bar':
      return { ...base, mark: { type: 'bar', color: cfg.colors[0] },
        encoding: { y: { field: 'label', type: 'nominal', title: c.x_label || null, ...order }, x: { field: 'value', type: 'quantitative', title: valueTitle || null }, ...(color ? { color } : {}) } } as vl.TopLevelSpec;
    case 'line': case 'area':
      return { ...base, mark: { type: c.chart_type, point: c.chart_type === 'line', color: hasSeries ? undefined : cfg.colors[0], opacity: c.chart_type === 'area' ? 0.8 : 1 },
        encoding: { x: { field: 'label', type: 'ordinal', title: c.x_label || null, ...order, axis: { labelAngle: 0 } }, y: { field: 'value', type: 'quantitative', title: valueTitle || null }, ...(color ? { color } : {}) } } as vl.TopLevelSpec;
    default:
      return { ...base, mark: { type: 'bar', color: hasSeries ? undefined : cfg.colors[0] },
        encoding: { x: { field: 'label', type: 'nominal', title: c.x_label || null, ...order, axis: { labelAngle: 0 } }, y: { field: 'value', type: 'quantitative', title: valueTitle || null },
          ...(color ? { color, xOffset: { field: 'series' } } : {}) } } as vl.TopLevelSpec;
  }
}

const slug = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ł/g, 'l')
  .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'wykres';

export async function renderChart(c: ChartInput, meta: { agentId: string; turnId: number | null }): Promise<{ svg: string; png: string }> {
  const compiled = vl.compile(buildSpec(c)).spec;
  const view = new vega.View(vega.parse(compiled), { renderer: 'none' });
  const svg = await view.toSVG();
  view.finalize();
  const png = Buffer.from(new Resvg(svg, { fitTo: { mode: 'zoom', value: 2 }, font: { loadSystemFonts: true, defaultFontFamily: 'DejaVu Sans' } }).render().asPng());
  const id = crypto.randomBytes(3).toString('hex');
  const base = `wykresy/${slug(c.name)}-${id}`;
  safeWriteFile(env.workspaceDir, `${base}.svg`, svg, 5_000_000);
  safeWriteBytes(env.workspaceDir, `${base}.png`, png, 10_000_000);
  getDb().prepare(`INSERT INTO images(ts, day, job_id, turn_id, agent_id, purpose, quality, provider, model, attempt, brief, prompt, path, chosen, cost_usd)
    VALUES (?,?,?,?,?, 'chart', 'standard', 'code', 'vega-lite', 1, ?, ?, ?, 1, 0)`)
    .run(nowIso(), warsawDate(), id, meta.turnId, meta.agentId, c.title, `${c.chart_type}: ${c.data.length} punktów danych; źródło: ${c.source}`, `${base}.png`);
  return { svg: `${base}.svg`, png: `${base}.png` };
}
