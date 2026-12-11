/** Draws diagrams in Chromium, several at a time, and measures their layout defects. */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { measure } from './measure.mjs';
import { domIds, flowEnds } from './model.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const BUILT = path.resolve(here, '../../packages/mermaid/dist/mermaid.min.js');

async function launch(chromium) {
  let reason;
  for (const executablePath of [process.env.CHROME_PATH, undefined, '/opt/pw-browsers/chromium']) {
    if (executablePath && !existsSync(executablePath)) {
      continue;
    }
    try {
      return await chromium.launch(
        executablePath ? { executablePath, args: ['--no-sandbox'] } : {}
      );
    } catch (error) {
      reason ??= error;
    }
  }
  throw new Error(
    `No Chromium to draw with. Run "npx playwright install chromium", or set CHROME_PATH to a Chrome or Edge. ${String(reason?.message ?? '').split('\n')[0]}`
  );
}

/**
 * Opens `size` pages. A diagram is drawn at its natural size, however wide: scaled down to fit,
 * the distances the checks are made in would mean less the larger the diagram is. `bundle` is the
 * mermaid to draw with, to compare one build with another.
 */
export async function openLab(size = 1, { timeout = 60_000, bundle = BUILT } = {}) {
  if (!existsSync(bundle)) {
    throw new Error(`${bundle} is missing; run "pnpm build:mermaid" first`);
  }
  const { chromium } = await import('playwright');
  const browser = await launch(chromium);
  const newPage = async () => {
    const page = await (await browser.newContext()).newPage();
    await page.setContent(
      '<!doctype html><html><body style="margin:0;background:white"><div id="c" style="width:60000px"></div></body></html>'
    );
    await page.addScriptTag({ path: bundle });
    await page.evaluate(() =>
      window.mermaid.initialize({ startOnLoad: false, securityLevel: 'loose' })
    );
    return page;
  };
  const idle = await Promise.all(Array.from({ length: size }, newPage));
  const waiting = [];
  const free = (page) => (waiting.length ? waiting.shift()(page) : idle.push(page));
  const take = () => (idle.length ? idle.pop() : new Promise((resolve) => waiting.push(resolve)));

  /** Runs `work` on a free page. A page that takes too long is replaced by a new one. */
  async function onPage(work) {
    const page = await take();
    let timer;
    const late = new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`timeout: not drawn within ${timeout / 1000} s`)),
        timeout
      );
    });
    let usable = true;
    try {
      const running = work(page);
      running.catch(() => undefined);
      return await Promise.race([running, late]);
    } catch (error) {
      usable = false;
      throw error;
    } finally {
      clearTimeout(timer);
      if (usable) {
        free(page);
      } else {
        await page
          .context()
          .close()
          .catch(() => undefined);
        free(await newPage());
      }
    }
  }

  const draw = (page, text) =>
    page.evaluate(async (source) => {
      const c = document.getElementById('c');
      c.innerHTML = '';
      try {
        const { svg } = await window.mermaid.render('d0', source);
        c.innerHTML = svg;
        return undefined;
      } catch (e) {
        document.getElementById('dd0')?.remove();
        return String(e?.message ?? e);
      }
    }, text);

  return {
    size,
    /**
     * Draws `text` and returns `{ issues }` or `{ error }`. With the diagram's model, flows are
     * held to the ends they are declared with and issues name the model's ids. `probe`, a
     * function run in the page with `probeArg` once the diagram is measured, adds what it returns
     * as `probed`, and `ms` says how long the drawing took.
     */
    async check(text, model, probe, probeArg) {
      try {
        return await onPage(async (page) => {
          const started = Date.now();
          const error = await draw(page, text);
          const ms = Date.now() - started;
          if (error) {
            return { error };
          }
          const issues = await page.evaluate(measure, model ? flowEnds(model) : undefined);
          if (model) {
            const { domId } = domIds(model);
            const names = new Map(model.nodes.map((n) => [domId(n.id), n.id]));
            for (const issue of issues) {
              issue.shapes = issue.shapes.map((id) => names.get(id) ?? id);
            }
          }
          return probe
            ? { issues, ms, probed: await page.evaluate(probe, probeArg) }
            : { issues, ms };
        });
      } catch (error) {
        return { error: String(error?.message ?? error) };
      }
    },
    /** Draws `text` to a PNG, the flows in `mark` (indexes) in red. */
    async shoot(text, file, mark = []) {
      await onPage(async (page) => {
        const error = await draw(page, text);
        if (error) {
          throw new Error(error);
        }
        await page.evaluate((flows) => {
          for (const i of flows) {
            const line = document.querySelector(`#c path[data-id="bpmn-edge-${i}"]`);
            line?.style.setProperty('stroke', 'red', 'important');
            line?.style.setProperty('stroke-width', '3px', 'important');
          }
        }, mark);
        await (await page.$('#c > svg')).screenshot({ path: file });
      });
    },
    close: () => browser.close(),
  };
}

/** Runs `work` over `items`, as many at once as `width`, and keeps their order. */
export async function inParallel(items, width, work) {
  const results = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.max(1, width) }, async () => {
      while (next < items.length) {
        const i = next++;
        results[i] = await work(items[i], i);
      }
    })
  );
  return results;
}
