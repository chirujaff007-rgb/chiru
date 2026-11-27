import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const baseUrl = 'http://127.0.0.1:4173/';
const out = path.resolve('preview-output');
fs.mkdirSync(out, { recursive: true });

const report = {
  testedAt: new Date().toISOString(),
  baseUrl,
  viewports: {},
  checks: {},
  consoleErrors: [],
  pageErrors: [],
  failedRequests: []
};

const browser = await chromium.launch({ headless: true });
try {
  async function inspectViewport(name, viewport) {
    const page = await browser.newPage({ viewport, deviceScaleFactor: name === 'mobile' ? 2 : 1 });
    page.on('console', msg => { if (msg.type() === 'error') report.consoleErrors.push({ viewport: name, text: msg.text() }); });
    page.on('pageerror', err => report.pageErrors.push({ viewport: name, text: String(err) }));
    page.on('requestfailed', req => report.failedRequests.push({ viewport: name, url: req.url(), error: req.failure()?.errorText }));

    const response = await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(3500);
    report.viewports[name] = {
      status: response?.status() ?? null,
      title: await page.title(),
      width: viewport.width,
      height: viewport.height
    };

    const dimensions = await page.evaluate(() => ({
      viewportWidth: innerWidth,
      documentWidth: document.documentElement.scrollWidth,
      documentHeight: document.documentElement.scrollHeight,
      hero: !!document.querySelector('.hero'),
      heroHeading: document.querySelector('.hero-title')?.innerText || '',
      portraitLoaded: document.querySelector('.portrait-frame img')?.naturalWidth > 0,
      brandLogosLoaded: [...document.querySelectorAll('.brand-logo')].map(img => ({
        alt: img.alt, loaded: img.complete && img.naturalWidth > 0, width: img.naturalWidth
      })),
      projects: document.querySelectorAll('.project-card').length,
      processSteps: document.querySelectorAll('.process-step').length,
      canvasPresent: !!document.querySelector('#motionCanvas'),
      supportLinks: [...document.querySelectorAll('#support a[href*="youtube.com"]')].map(a => a.href)
    }));
    report.viewports[name].dimensions = dimensions;

    await page.screenshot({ path: path.join(out, name + '-hero.png'), fullPage: false, animations: 'disabled', timeout: 30000 });
    for (const sectionName of ['work', 'brands', 'production', 'motion-lab', 'support']) {
      const section = page.locator('#' + sectionName);
      if (await section.count()) {
        await section.screenshot({ path: path.join(out, name + '-' + sectionName + '.png'), animations: 'disabled', timeout: 30000 });
      }
    }

    return { page, dimensions };
  }

  const desktop = await inspectViewport('desktop', { width: 1440, height: 1000 });
  const mobile = await inspectViewport('mobile', { width: 390, height: 844 });

  report.checks.httpDesktop = report.viewports.desktop.status === 200;
  report.checks.httpMobile = report.viewports.mobile.status === 200;
  report.checks.desktopNoHorizontalOverflow = report.viewports.desktop.dimensions.documentWidth <= 1440;
  report.checks.mobileNoHorizontalOverflow = report.viewports.mobile.dimensions.documentWidth <= 390;
  report.checks.portraitLoaded = report.viewports.desktop.dimensions.portraitLoaded && report.viewports.mobile.dimensions.portraitLoaded;
  report.checks.twoBrandLogosLoaded = report.viewports.desktop.dimensions.brandLogosLoaded.length === 2 &&
    report.viewports.desktop.dimensions.brandLogosLoaded.every(x => x.loaded);
  report.checks.sixProjectCards = report.viewports.desktop.dimensions.projects === 6;
  report.checks.fiveProcessSteps = report.viewports.desktop.dimensions.processSteps === 5;
  report.checks.motionCanvasPresent = report.viewports.desktop.dimensions.canvasPresent;
  report.checks.twoSupportChannels = report.viewports.desktop.dimensions.supportLinks.length >= 2;

  // Return to the top after section screenshots before testing the header menu.
  await desktop.page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await desktop.page.waitForTimeout(350);

  // Check navigation open/close on desktop.
  await desktop.page.locator('.menu-toggle').click();
  report.checks.navigationOpens = await desktop.page.locator('.menu-panel').evaluate(el => el.classList.contains('open'));
  await desktop.page.locator('.menu-panel a[href="#brands"]').click();
  report.checks.navigationClosesAfterSelection = await desktop.page.locator('.menu-panel').evaluate(el => !el.classList.contains('open'));

  // Verify filter behavior.
  await desktop.page.locator('.filter[data-filter="games"]').click();
  report.checks.gameFilterShowsThree = await desktop.page.locator('.project-card:visible').count() === 3;
  await desktop.page.locator('.filter[data-filter="all"]').click();

  // Verify project detail modal.
  await desktop.page.locator('.project-card[data-project="cow"] .project-open').click();
  report.checks.projectModalOpens = await desktop.page.locator('#projectModal.open').count() === 1;
  report.checks.projectModalHasTitle = (await desktop.page.locator('#modalTitle').innerText()).includes('COW PARADISE');
  await desktop.page.locator('.modal-close').click();
  report.checks.projectModalCloses = await desktop.page.locator('#projectModal.open').count() === 0;

  // Verify motion modes change the live status and are keyboard/button accessible.
  for (const mode of ['pulse', 'ribbon', 'orbit']) {
    await desktop.page.locator('.lab-mode[data-mode="' + mode + '"]').click();
    const readout = (await desktop.page.locator('#labReadout').innerText()).trim();
    report.checks['motionMode_' + mode] = readout === 'MODE: ' + mode.toUpperCase();
  }

  report.checks.noUncaughtPageErrors = report.pageErrors.length === 0;
  report.checks.desktopHeroTitlePresent = report.viewports.desktop.dimensions.heroHeading.replace(/\\s/g, ' ').includes('MAKE');
  report.checks.mobileHeroTitlePresent = report.viewports.mobile.dimensions.heroHeading.replace(/\\s/g, ' ').includes('MAKE');

  await desktop.page.close();
  await mobile.page.close();
} finally {
  await browser.close();
}

const passed = Object.entries(report.checks).filter(([, value]) => value === true).map(([key]) => key);
const failed = Object.entries(report.checks).filter(([, value]) => value !== true).map(([key, value]) => ({ key, value }));
report.summary = { passed: passed.length, failed: failed.length, failedChecks: failed };
fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
fs.writeFileSync(path.join(out, 'report.txt'),
  'CHIRAG N PORTFOLIO — VISUAL PREVIEW QA\n' +
  'Passed: ' + passed.length + '\nFailed: ' + failed.length + '\n\n' +
  (failed.length ? failed.map(x => 'FAIL ' + x.key + ': ' + JSON.stringify(x.value)).join('\n') : 'All automated checks passed.') +
  '\n\nSee report.json for viewport measurements, browser errors and details.\n');

console.log(JSON.stringify(report.summary, null, 2));
if (failed.length) process.exitCode = 1;
