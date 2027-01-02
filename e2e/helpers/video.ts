// cspell:ignore puppeteer Puppeteer chromium Chromium e2e E2E mp4 ffmpeg vitest png yuv bt709 libx264 crf faststart bicubic rnd chroma stderr screencast

import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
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

type CapturedFrame = {
	at: number;
	png: Buffer;
};

const toEven = (value: number) => value + (value % 2);

/**
 * Reads frame dimensions from the PNG IHDR chunk
 */
const readPngSize = (png: Buffer) => ({
	width: png.readUInt32BE(16),
	height: png.readUInt32BE(20),
});

/**
 * The CDP screencast only streams frames (PNG) and cannot produce a video
 * file, so ffmpeg encodes the captured frames to H.264 yuv420p with explicit
 * limited-range BT.709 conversion and tags. A video stream has a fixed frame
 * size, while recorded pages can change size during a test (for example the
 * popup window grows with its content), so frames are fitted onto a canvas
 * sized to the largest captured frame.
 *
 * Chrome's own recorder `Page.startScreenRecording` (Puppeteer
 * `page.record()`) would avoid the ffmpeg dependency, but it encodes
 * full-range AV1 without quality/bitrate controls, so light tones clip to
 * white (full range read as limited) and text looks blurry in common
 * players — that is why it is not used.
 */
const buildFfmpegArgs = (
	outputPath: string,
	canvasWidth: number,
	canvasHeight: number,
) => {
	const videoFilters = [
		// Fit the frame into the canvas and center it
		`pad=${canvasWidth}:${canvasHeight}:(ow-iw)/2:(oh-ih)/2:black`,
		// Convert to limited-range BT.709 and tag it
		'scale=out_color_matrix=bt709:out_range=limited:flags=bicubic+accurate_rnd+full_chroma_int',
		'format=yuv420p',
	].join(',');

	return [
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
		videoFilters,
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
};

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

const encodeVideo = async (
	filePath: string,
	frames: CapturedFrame[],
	stoppedAt: number,
) => {
	const maxWidth = frames.reduce(
		(width, frame) => Math.max(width, readPngSize(frame.png).width),
		0,
	);
	const maxHeight = frames.reduce(
		(height, frame) => Math.max(height, readPngSize(frame.png).height),
		0,
	);

	const ffmpeg = spawn(
		'ffmpeg',
		buildFfmpegArgs(filePath, toEven(maxWidth), toEven(maxHeight)),
		{ stdio: ['pipe', 'ignore', 'pipe'] },
	);

	let spawnError: Error | null = null;
	ffmpeg.once('error', (error) => {
		spawnError = error;
		console.warn(`Failed to encode video "${filePath}":`, error);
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

	// Repeat each frame for its time slots, so the video keeps real-time pacing
	let frameIndex = 0;
	for (
		let slotAt = frames[0].at;
		slotAt < stoppedAt;
		slotAt += VIDEO_FRAME_INTERVAL_MS
	) {
		while (
			frameIndex + 1 < frames.length &&
			frames[frameIndex + 1].at <= slotAt
		) {
			frameIndex++;
		}

		if (spawnError !== null) break;

		if (!ffmpeg.stdin.write(frames[frameIndex].png)) {
			const drained = once(ffmpeg.stdin, 'drain').catch(() => {});
			await Promise.race([drained, closed]);
		}
	}

	ffmpeg.stdin.end();
	const code = await closed;
	if (spawnError !== null) return;
	if (code !== 0) {
		console.warn(
			`ffmpeg exited with code ${code} while encoding "${filePath}":\n${stderr}`,
		);
	}
};

/**
 * Starts recording the page into `e2e/.artifacts/<name>/<fileName>` as an mp4
 * video (H.264, limited-range BT.709). No-op unless `E2E_RECORD=1` and ffmpeg
 * is available.
 *
 * Frames come from the CDP screencast: Chrome pushes a PNG frame whenever the
 * page repaints. Frames are buffered during the test and encoded on stop,
 * once the largest frame size is known, so pages that change size during a
 * test (e.g. the popup window grows with its content) still produce a valid
 * video. This avoids `page.screenshot()` polling, which blocks on background
 * tabs in Linux headless Chrome (chromium issue 571157133) and forces a full
 * render on every captured frame.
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

	let stopped = false;
	const frames: CapturedFrame[] = [];

	// Frames are pushed by the CDP screencast on every repaint of the page
	const session = await page.createCDPSession();
	session.on('Page.screencastFrame', (event) => {
		const png = Buffer.from(event.data, 'base64');

		// Drop identical consecutive frames: the encoder repeats them anyway
		const lastFrame = frames.at(-1);
		if (
			!stopped &&
			png.length >= 24 &&
			(lastFrame === undefined || !lastFrame.png.equals(png))
		) {
			frames.push({ at: Date.now(), png });
		}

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
		return null;
	}

	console.log(`Recording page video to ${filePath}`);

	const stop = async () => {
		if (stopped) return;
		stopped = true;
		const stoppedAt = Date.now();

		try {
			await session.send('Page.stopScreencast');
		} catch {
			// Page/target may already be closed
		}
		await session.detach().catch(() => {});

		if (frames.length === 0) {
			console.warn(`No screencast frames were received for "${filePath}"`);
			return;
		}

		await encodeVideo(filePath, frames, stoppedAt);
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
