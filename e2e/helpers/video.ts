// cspell:ignore puppeteer Puppeteer chromium Chromium e2e E2E mp4 ffmpeg vitest png yuv bt709 libx264 crf faststart bicubic rnd chroma stderr screencast

import { spawn, spawnSync } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

import type { Page } from 'puppeteer';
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

// ~10 fps is enough to follow a test session and keeps key states readable
const VIDEO_FPS = 10;
const VIDEO_FRAME_INTERVAL_MS = Math.round(1000 / VIDEO_FPS);

// Match the browser viewport from `launchBrowser()` (`defaultViewport`)
const VIDEO_MAX_WIDTH = 1280;
const VIDEO_MAX_HEIGHT = 900;

/**
 * The CDP screencast only streams frames (PNG/JPEG) and cannot produce a
 * video file, so an encoder is still required: ffmpeg encodes the frames to
 * H.264 yuv420p with explicit limited-range BT.709 conversion and tags.
 *
 * Chrome's own recorder `Page.startScreenRecording` (Puppeteer
 * `page.record()`) would avoid the ffmpeg dependency, but it encodes
 * full-range AV1 without quality/bitrate controls, so light tones clip to
 * white (full range read as limited) and text looks blurry in common
 * players — that is why it is not used.
 */
const buildFfmpegArgs = (outputPath: string) => [
	'-y',
	'-loglevel',
	'error',
	'-f',
	'image2pipe',
	'-framerate',
	String(VIDEO_FPS),
	'-c:v',
	'png',
	'-i',
	'-',
	'-vf',
	// Pad odd dimensions: libx264 with yuv420p requires even width and height
	'scale=out_color_matrix=bt709:out_range=limited:flags=bicubic+accurate_rnd+full_chroma_int,format=yuv420p,pad=ceil(iw/2)*2:ceil(ih/2)*2',
	'-c:v',
	'libx264',
	'-preset',
	'veryfast',
	'-crf',
	'18',
	'-pix_fmt',
	'yuv420p',
	'-color_range',
	'tv',
	'-colorspace',
	'bt709',
	'-color_primaries',
	'bt709',
	'-color_trc',
	'bt709',
	'-movflags',
	'+faststart',
	outputPath,
];

const ensureFfmpeg = () => {
	if (spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0) {
		return true;
	}

	console.warn(
		'ffmpeg is not installed, so E2E_RECORD=1 video recording is skipped. ' +
			'Install ffmpeg (https://ffmpeg.org/) and ensure it is available in PATH.',
	);
	return false;
};

const sleep = (durationMs: number) =>
	new Promise((resolve) => setTimeout(resolve, durationMs));

/**
 * Starts recording the page into `e2e/.artifacts/<name>/<fileName>` as an mp4
 * video (H.264, limited-range BT.709). No-op unless `E2E_RECORD=1` and ffmpeg
 * is available.
 *
 * Frames come from the CDP screencast: Chrome pushes a PNG frame whenever the
 * page repaints, and the latest frame is repeated at a fixed frame rate to
 * fill the video timeline. This avoids `page.screenshot()` polling, which
 * blocks on background tabs in Linux headless Chrome (chromium issue
 * 571157133) and forces a full render on every captured frame.
 *
 * Must be called inside a test body: the recording is stopped (and the file
 * finalized) via `onTestFinished`, which runs before the browser is closed.
 */
export const recordPageVideo = async (
	page: Page,
	{ name, fileName }: RecordPageVideoOptions,
): Promise<PageRecording | null> => {
	if (!isVideoRecordingEnabled()) return null;
	if (!ensureFfmpeg()) return null;

	const directory = resolveArtifactDirectory(name);
	await mkdir(directory, { recursive: true });

	const filePath = path.join(directory, fileName);
	const ffmpeg = spawn('ffmpeg', buildFfmpegArgs(filePath), {
		stdio: ['pipe', 'ignore', 'pipe'],
	});

	// Recording is a diagnostic aid, so failures must not fail the test
	let spawnError: Error | null = null;
	ffmpeg.once('error', (error) => {
		spawnError = error;
		console.warn(`Failed to start video recording "${filePath}":`, error);
	});
	// Ignore EPIPE errors when ffmpeg exits before the next frame is written
	ffmpeg.stdin.on('error', () => {});

	let stderr = '';
	ffmpeg.stderr.setEncoding('utf8');
	ffmpeg.stderr.on('data', (chunk: string) => {
		stderr = (stderr + chunk).slice(-4000);
	});

	const closed = new Promise<number | null>((resolve) => {
		ffmpeg.once('close', (code) => resolve(code));
	});

	// Frames are pushed by the CDP screencast on every repaint of the page
	const session = await page.createCDPSession();
	let lastFrame: Buffer | null = null;
	let receivedFrames = 0;

	session.on('Page.screencastFrame', (event) => {
		lastFrame = Buffer.from(event.data, 'base64');
		receivedFrames++;

		void session
			.send('Page.screencastFrameAck', { sessionId: event.sessionId })
			.catch(() => {});
	});

	try {
		await session.send('Page.enable');
		await session.send('Page.startScreencast', {
			format: 'png',
			everyNthFrame: 1,
			maxWidth: VIDEO_MAX_WIDTH,
			maxHeight: VIDEO_MAX_HEIGHT,
		});
	} catch (error) {
		console.warn(`Failed to start screencast for "${filePath}":`, error);
		await session.detach().catch(() => {});
		ffmpeg.stdin.end();
		await closed;
		return null;
	}

	console.log(`Recording page video to ${filePath}`);

	let stopped = false;
	let slotAt = Date.now();

	const pumpFrames = async () => {
		while (!stopped) {
			if (lastFrame !== null && !ffmpeg.stdin.writableEnded) {
				// Repeat the latest frame for every elapsed slot, so the video
				// keeps real-time pacing and dwells on states between repaints
				const slots = Math.min(
					Math.max(1, Math.round((Date.now() - slotAt) / VIDEO_FRAME_INTERVAL_MS)),
					VIDEO_FPS,
				);
				slotAt += slots * VIDEO_FRAME_INTERVAL_MS;

				for (let slot = 0; slot < slots; slot++) {
					ffmpeg.stdin.write(lastFrame);
				}
			}

			const delay = slotAt + VIDEO_FRAME_INTERVAL_MS - Date.now();
			await sleep(delay > 0 ? delay : VIDEO_FRAME_INTERVAL_MS);
		}
	};

	const pumpPromise = pumpFrames();

	const stop = async () => {
		if (stopped) return;
		stopped = true;

		await pumpPromise;

		try {
			await session.send('Page.stopScreencast');
		} catch {
			// Page/target may already be closed
		}
		await session.detach().catch(() => {});

		ffmpeg.stdin.end();

		const code = await closed;
		if (receivedFrames === 0) {
			console.warn(`No screencast frames were received for "${filePath}"`);
		}
		if (spawnError !== null) return;
		if (code !== 0) {
			console.warn(
				`ffmpeg exited with code ${code} while encoding "${filePath}":\n${stderr}`,
			);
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
