// cspell:ignore puppeteer Puppeteer chromium Chromium e2e E2E mp4 ffmpeg vitest

import { mkdir } from 'node:fs/promises';
import path from 'node:path';

import type { Page, ScreenRecording } from 'puppeteer';
import { onTestFinished } from 'vitest';

import { resolveArtifactDirectory } from './artifacts';

export const isVideoRecordingEnabled = () => process.env.E2E_RECORD === '1';

export type RecordPageVideoOptions = {
	/** Artifact directory name, e.g. `select-translator-text-selection` */
	name: string;
	/** Video file name inside the artifact directory, e.g. `page.mp4` */
	fileName: string;
};

export type PageRecording = {
	filePath: string;
	stop: () => Promise<void>;
};

// Keep recordings small: cap frame rate and size to the test viewport
const VIDEO_FRAME_RATE = 15;
const VIDEO_MAX_WIDTH = 1280;
const VIDEO_MAX_HEIGHT = 900;

/**
 * Starts recording the page content into `e2e/.artifacts/<name>/<fileName>`
 * (mp4 stream, no ffmpeg needed). No-op unless `E2E_RECORD=1`.
 *
 * Must be called inside a test body: the recording is stopped (and the file
 * flushed) via `onTestFinished`, which runs before the browser is closed.
 */
export const recordPageVideo = async (
	page: Page,
	{ name, fileName }: RecordPageVideoOptions,
): Promise<PageRecording | null> => {
	if (!isVideoRecordingEnabled()) return null;

	const directory = resolveArtifactDirectory(name);
	await mkdir(directory, { recursive: true });

	const filePath = path.join(directory, fileName);

	// Recording is a diagnostic aid, so a failure to start it must not fail the test
	let recording: ScreenRecording;
	try {
		recording = await page.record({
			path: filePath,
			frameRate: VIDEO_FRAME_RATE,
			maxWidth: VIDEO_MAX_WIDTH,
			maxHeight: VIDEO_MAX_HEIGHT,
		});
	} catch (error) {
		console.warn(`Failed to start video recording "${filePath}":`, error);
		return null;
	}
	console.log(`Recording page video to ${filePath}`);

	let stopped = false;
	const stop = async () => {
		if (stopped) return;
		stopped = true;

		try {
			await recording.stop();
		} catch (error) {
			console.warn(`Failed to stop video recording "${filePath}":`, error);
		}
	};

	onTestFinished(stop);

	return { filePath, stop };
};

/**
 * Holds the current screen state for a moment so it is visible on the
 * recorded video. This is a deliberate dwell, not a synchronization wait.
 * No-op when recording is disabled.
 */
export const holdKeyFrame = async (durationMs = 1_000) => {
	if (!isVideoRecordingEnabled()) return;

	await new Promise((resolve) => setTimeout(resolve, durationMs));
};
