/**
 * E2E: Clicking Tabnine in the + Agent provider picker spawns the mock tabnine binary.
 *
 * When both `claude` and `tabnine` are on PATH, clicking "+ Agent" opens a provider
 * picker dropdown. This test selects "Tabnine CLI" and asserts the mock binary was
 * invoked (invocations.log exists and is non-empty).
 *
 * NOTE: The provider picker is only shown when availableProviders.length > 1.
 * The mock-tabnine script handles `--version` with exit 0 so detectAvailableProviders()
 * in PixelAgentsViewProvider.ts picks it up at settings load time.
 */
import { test, expect } from '@playwright/test';
import fs from 'fs';

import { launchVSCode, waitForWorkbench } from '../helpers/launch';
import { getPixelAgentsFrame, openPixelAgentsPanel } from '../helpers/webview';

test('clicking Tabnine in the provider picker spawns mock tabnine', async ({}, testInfo) => {
  const session = await launchVSCode(testInfo.title);
  const { window, tabnineMockLogFile } = session;
  const runVideo = window.video();

  test.setTimeout(120_000);

  try {
    // 1. Wait for VS Code workbench to be ready
    await waitForWorkbench(window);

    // 2. Open the Pixel Agents panel
    await openPixelAgentsPanel(window);

    // 3. Find the webview frame — wait for + Agent button to appear
    const frame = await getPixelAgentsFrame(window);

    // 4. Click + Agent — because both claude and tabnine are on PATH the
    //    provider picker dropdown opens (hasMultipleProviders === true)
    const addAgentButton = frame.locator('button', { hasText: '+ Agent' });
    await expect(addAgentButton).toBeVisible({ timeout: 30_000 });
    await addAgentButton.click();

    // 5. Click "Tabnine CLI" in the provider picker dropdown
    const tabnineItem = frame.locator('text=Tabnine CLI');
    await expect(tabnineItem).toBeVisible({ timeout: 5_000 });
    await tabnineItem.click();

    // 6. Assert: mock tabnine was invoked
    //    The mock script writes to $HOME/.tabnine-mock/invocations.log
    await expect
      .poll(
        () => {
          try {
            return fs.readFileSync(tabnineMockLogFile, 'utf8').trim().length > 0;
          } catch {
            return false;
          }
        },
        {
          message: `Expected invocations.log at ${tabnineMockLogFile} to be non-empty`,
          timeout: 30_000,
          intervals: [500, 1000],
        },
      )
      .toBe(true);

    const invocationLog = fs.readFileSync(tabnineMockLogFile, 'utf8');
    await testInfo.attach('mock-tabnine-invocations', {
      body: invocationLog,
      contentType: 'text/plain',
    });
  } finally {
    // Save a screenshot of the final state regardless of outcome
    try {
      const screenshot = await window.screenshot();
      await testInfo.attach('final-screenshot', {
        body: screenshot,
        contentType: 'image/png',
      });
    } catch {
      // screenshot failure is non-fatal
    }

    await session.cleanup();

    if (runVideo) {
      try {
        const videoPath = testInfo.outputPath('run-video.webm');
        await runVideo.saveAs(videoPath);
        await testInfo.attach('run-video', {
          path: videoPath,
          contentType: 'video/webm',
        });
      } catch {
        // video attachment failure is non-fatal
      }
    }
  }
});
