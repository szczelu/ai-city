import { z } from 'zod';
import { renderChart } from '../images/charts.ts';
import { runImageJob } from '../images/router.ts';
import fs from 'node:fs';
import { env, policy } from '../config.ts';
import { registerTool } from './registry.ts';

/** Grafik pilnuje miejsca na dysku: poniżej progu nie generuje nowych plików. */
export function diskCheck(): string | null {
  try {
    const st = fs.statfsSync(env.workspaceDir);
    const freeGb = (st.bavail * st.bsize) / 1024 ** 3;
    const min = policy().disk.min_free_gb;
    return freeGb < min ? `Za mało miejsca na dysku: ${freeGb.toFixed(1)} GB wolne (minimum ${min} GB). Zgłoś Szefowi — trzeba posprzątać stare pliki.` : null;
  } catch { return null; }
}

registerTool({
  name: 'generate_image',
  risk: 'internal',
  description: 'Generuje obraz modelem AI z automatyczną pętlą jakości (ocena przez Claude z wizją, poprawka promptu, ponowna próba). '
    + 'Model dobierany wg celu: sketch = szkice/testy (najtańszy), sales = grafiki sprzedażowe i zdjęcia produktowe, text_heavy = grafiki z dużą ilością tekstu. '
    + 'NIE używaj do wykresów ani danych liczbowych — do tego jest create_chart. Kosztuje pieniądze: nie generuj zbędnych obrazów.',
  schema: z.strictObject({
    prompt: z.string().min(40).describe('Szczegółowy prompt (najlepiej po angielsku): obiekt, kompozycja, tło, światło, styl, kolory, ujęcie aparatu'),
    brief: z.string().min(10).describe('Po co jest ten obraz i jakie warunki musi spełnić (po polsku) — według tego ocenia go oceniający'),
    purpose: z.enum(['sketch', 'sales', 'text_heavy']),
    quality: z.enum(['draft', 'standard', 'high']).default('standard'),
    aspect: z.enum(['1:1', '4:3', '3:4', '16:9', '9:16']).default('1:1'),
    required_text: z.string().max(300).optional().describe('Dokładny tekst, który ma się znaleźć na obrazie (sprawdzany znak po znaku)'),
    name: z.string().min(2).max(60).describe('Krótka nazwa pliku, np. "kubek-termiczny-glowne"'),
  }),
  run: async (i, ctx) => diskCheck() ? { content: diskCheck()!, isError: true } : runImageJob({
    agentId: ctx.agentId, turnId: ctx.turnId, brief: i.brief, prompt: i.prompt, purpose: i.purpose,
    quality: i.quality, aspect: i.aspect, name: i.name, requiredText: i.required_text,
  }),
});

registerTool({
  name: 'create_chart',
  risk: 'internal',
  description: 'Rysuje wykres z danych KODEM (dokładne liczby), zapisuje PNG i SVG w folderze wykresy/. Używaj zawsze do wykresów i grafik z danymi. '
    + 'Podawaj wyłącznie prawdziwe dane z zadania, plików lub analiz — nigdy nie wymyślaj liczb.',
  schema: z.strictObject({
    name: z.string().min(2).max(60),
    title: z.string().min(2).max(120),
    chart_type: z.enum(['bar', 'horizontal_bar', 'line', 'area', 'pie']),
    data: z.array(z.strictObject({ label: z.string().max(60), value: z.number(), series: z.string().max(40).optional() })).min(1).max(500),
    x_label: z.string().default(''),
    y_label: z.string().default(''),
    unit: z.string().default('').describe('np. "zł", "szt.", "%"'),
    source: z.string().min(2).describe('Skąd pochodzą dane (plik, analiza, źródło) — pojawi się na wykresie'),
  }),
  run: async (i, ctx) => {
    const full = diskCheck();
    if (full) return { content: full, isError: true };
    const r = await renderChart(i, { agentId: ctx.agentId, turnId: ctx.turnId });
    return `Wykres gotowy: ${r.png} (oraz wersja wektorowa ${r.svg}).`;
  },
});
