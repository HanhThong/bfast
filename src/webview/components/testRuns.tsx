// What a test run left behind, on a board's Tests tab: its videos, images and
// traces, shown in place, and the files that are only listed.
//
// Everything here is data the host handed over — the file names came from
// disk, and the results folder may be pulled from git — so a name becomes a url
// only through `evidenceUrl`, which refuses what BFAST would not have written
// itself, and an Open button only when the host can act on it.

import { useEffect, useRef, useState, type ReactNode, type SyntheticEvent } from 'react';
import type { TestRunFile, TestRunRecord } from '../../data/types';
import { evidenceUrl } from '../../shared/evidencePath';
import {
	describeMediaFailure,
	FORMAT_ADVICE,
	OPEN_IN_EDITOR_ADVICE,
	PROBE_DECODERS,
	PROBE_TYPES,
	probeSentence,
	probeVerdict,
	REVEAL_ADVICE,
	type MediaFailure,
	type PlayerProbe
} from '../../shared/mediaError';
import { canDecodeHere, WebCodecsPlayer } from './videoPlayer';
import { TraceFigure } from './traceViewer';
import { evidenceCaption, evidenceKind, formatBytes, sortEvidenceFiles } from '../../testing/testReport';
import type { TestsState } from '../app';
import { errorMessage } from '../../platform/errors';

export const MAX_TEST_LOG_LINES = 500;

/**
 * Appended to a video's media key for the host's VP8 re-encoding of it, so the
 * file's own bytes and the converted ones are two entries, never one
 * overwriting the other.
 */
export const CONVERTED_MEDIA_SUFFIX = '#vp8';

export function EvidenceFiles({
	testCase,
	run,
	base,
	eager,
	canOpen,
	media,
	traces,
	traceFrames,
	traceViewer,
	onLoadMedia,
	onLoadTrace,
	onLoadTraceFrame,
	onOpenTraceViewer,
	onOpenTraceSource,
	onOpenEvidence
}: {
	testCase: string;
	run: TestRunRecord;
	base?: string;
	eager: boolean;
	canOpen: boolean;
	media: TestsState['media'];
	traces: TestsState['traces'];
	traceFrames: TestsState['traceFrames'];
	traceViewer: TestsState['traceViewer'];
	onLoadMedia: (testCase: string, run: string, file: string, convert?: boolean) => void;
	onLoadTrace: (testCase: string, run: string, file: string) => void;
	onLoadTraceFrame: (testCase: string, run: string, file: string, frame: string) => void;
	onOpenTraceViewer: (testCase: string, run: string, file: string) => void;
	onOpenTraceSource: (file: string, line: number, column?: number) => void;
	onOpenEvidence: (testCase: string, run: string, file?: string) => void;
}) {
	if (run.files.length === 0) {
		return run.evidencePattern ? (
			<p className="test-run-none">
				No evidence files matched <code>{run.evidencePattern}</code>. Recording off for this run, or the
				folder was cleared by another?
			</p>
		) : null;
	}

	const files = sortEvidenceFiles(run.files);
	const rows: ReactNode[] = [];
	for (const file of files) {
		const kind = evidenceKind(file.name);
		const url = file.missing ? undefined : evidenceUrl(base, run.id, file.name);
		const caption = evidenceCaption(file.name);
		if (kind === 'video' && url) {
			rows.push(
				<VideoFigure
					key={file.name}
					file={file}
					url={url}
					caption={caption}
					eager={eager}
					media={media[`${testCase}/${run.id}/${file.name}`]}
					converted={media[`${testCase}/${run.id}/${file.name}${CONVERTED_MEDIA_SUFFIX}`]}
					onLoadMedia={() => onLoadMedia(testCase, run.id, file.name)}
					onLoadConverted={() => onLoadMedia(testCase, run.id, file.name, true)}
					onOpen={() => onOpenEvidence(testCase, run.id, file.name)}
				/>
			);
		} else if (kind === 'archive') {
			const traceKey = `${testCase}/${run.id}/${file.name}`;
			rows.push(
				<TraceFigure
					key={file.name}
					file={file}
					url={url}
					traceKey={traceKey}
					entry={traces[traceKey]}
					frames={traceFrames}
					traceViewer={traceViewer}
					onLoad={() => onLoadTrace(testCase, run.id, file.name)}
					onLoadFrame={(frame) => onLoadTraceFrame(testCase, run.id, file.name, frame)}
					onOpenViewer={() => onOpenTraceViewer(testCase, run.id, file.name)}
					onOpenSource={onOpenTraceSource}
					onReveal={() => onOpenEvidence(testCase, run.id)}
				/>
			);
		} else if (kind === 'image' && url) {
			rows.push(
				<figure className="test-run-image" key={file.name}>
					<img src={url} alt={file.name} />
					<figcaption>
						{file.name}{' '}
						<button
							type="button"
							className="scan-issue-location"
							onClick={() => onOpenEvidence(testCase, run.id, file.name)}
						>
							Open in editor
						</button>
					</figcaption>
				</figure>
			);
		} else {
			rows.push(
				<FileRow
					key={file.name}
					file={file}
					// Open goes to the host, which opens text in an editor, runs the
					// evidence command for the rest, or reveals when none is configured.
					present={!file.missing}
					canOpen={!file.missing && url !== undefined}
					opensWith={canOpen ? 'the evidence command' : 'the file manager'}
					onOpen={() => onOpenEvidence(testCase, run.id, file.name)}
					onReveal={() => onOpenEvidence(testCase, run.id)}
				/>
			);
		}
	}
	return <div className="test-run-files">{rows}</div>;
}

/**
 * What this player claims to play — asked only once a file delivered in full
 * has failed, when the answer is the one thing that says whether converting
 * the recording would help. `canPlayType` is the media element's own word;
 * WebCodecs is asked too, since it decodes without the editor's demuxer.
 */
async function probePlayer(): Promise<PlayerProbe> {
	const probe: PlayerProbe = { canPlay: {} };
	const element = document.createElement('video');
	for (const { label, type } of PROBE_TYPES) {
		probe.canPlay[label] = element.canPlayType(type) || 'no';
	}
	const decoder = (globalThis as { VideoDecoder?: { isConfigSupported?: (config: { codec: string }) => Promise<{ supported?: boolean }> } }).VideoDecoder;
	if (decoder?.isConfigSupported) {
		probe.decoders = {};
		for (const { label, codec } of PROBE_DECODERS) {
			try {
				probe.decoders[label] = (await decoder.isConfigSupported({ codec })).supported === true;
			} catch {
				probe.decoders[label] = false;
			}
		}
	}
	const agent = navigator.userAgent;
	probe.chromium = /Chrome\/(\d+)/.exec(agent)?.[1];
	probe.platform = /Windows/.test(agent) ? 'Windows' : /Mac OS/.test(agent) ? 'macOS' : /Linux/.test(agent) ? 'Linux' : undefined;
	return probe;
}

/**
 * Once this editor has refused a WebM blob its own decoder then played, the
 * next video skips the blob and goes straight to the decoder: the refusal is
 * the editor build's, not the file's, and paying it once per video would put
 * two failures and a grey box in front of every recording on the tab.
 */
let editorRefusesWebm = false;

/** The bytes the host posted, back into what a Blob takes. */
function decodeBase64(text: string): Uint8Array<ArrayBuffer> {
	const binary = atob(text);
	const bytes = new Uint8Array(new ArrayBuffer(binary.length));
	for (let index = 0; index < binary.length; index++) {
		bytes[index] = binary.charCodeAt(index);
	}
	return bytes;
}

/**
 * The inline player, and the truth when it fails. A media element that cannot
 * load shows nothing but a grey box, so its failure is read by
 * `describeMediaFailure` and written under it with what to do about it.
 *
 * Three routes, tried in order, each cheaper than the next is capable:
 * 1. `loader` — the editor's own `<video>` on the resource-loader url.
 * 2. `blob` — the same element on the file's bytes, fetched from the
 *    extension host over the message bridge. Over some remote connections
 *    the loader hands the player nothing it can demux
 *    (`DEMUXER_ERROR_COULD_NOT_OPEN`), which reads like a codec problem and
 *    is not; the bytes arriving another way settles it.
 * 3. `decoder` — the board's own player (`videoPlayer.tsx`): WebM demuxed
 *    in JavaScript and decoded with WebCodecs, for an editor whose demuxer
 *    refuses a container its decoders play (VS Code on Windows with VP8 WebM,
 *    microsoft/vscode#195758).
 * 4. `converting` — the editor has no decoder for the codec at all (VS Code
 *    on Windows and VP9, which Playwright records from 1.65), so the host
 *    re-encodes the file as VP8 WebM with ffmpeg and routes 2 and 3 run again
 *    on those bytes. Once only: a converted file that still fails is final.
 * When all of them fail, the file is the problem, and the advice says so — and
 * says that installing codecs cannot help, since the player is the editor's.
 */
function VideoFigure({
	file,
	url,
	caption,
	eager,
	media,
	converted,
	onLoadMedia,
	onLoadConverted,
	onOpen
}: {
	file: TestRunFile;
	url: string;
	caption?: string;
	eager: boolean;
	/** The host's answer to `onLoadMedia`, once there is one. */
	media?: { data: string; mime: string } | { error: string };
	/** The host's answer to `onLoadConverted`: the file re-encoded as VP8 WebM. */
	converted?: { data: string; mime: string } | { error: string };
	onLoadMedia: () => void;
	onLoadConverted: () => void;
	onOpen: () => void;
}) {
	const [failure, setFailure] = useState<MediaFailure | undefined>(undefined);
	const [route, setRoute] = useState<'loader' | 'fetching' | 'blob' | 'decoder' | 'converting' | 'exhausted'>(
		'loader'
	);
	const [blobUrl, setBlobUrl] = useState<string | undefined>(undefined);
	const bytesRef = useRef<Uint8Array | undefined>(undefined);
	const [probe, setProbe] = useState<PlayerProbe | undefined>(undefined);
	/** The bytes in `bytesRef` are the host's VP8 conversion, not the file's own. */
	const [usingConverted, setUsingConverted] = useState(false);
	/** Why the file's own bytes could not be played — said again if the conversion fails too. */
	const refusalRef = useRef('');
	// What the decoder route is asked about: the converted bytes are WebM whatever the file was.
	const decodeName = usingConverted ? 'converted.webm' : file.name;

	// The bytes landed: make the blob and point the player at it. Or they did
	// not, and the host said why.
	useEffect(() => {
		if (route !== 'fetching' || !media) {
			return;
		}
		if ('error' in media) {
			setRoute('exhausted');
			setFailure({
				kind: 'transport',
				summary: `The file could not be loaded from the extension host either: ${media.error}`,
				advice: [OPEN_IN_EDITOR_ADVICE, REVEAL_ADVICE]
			});
			return;
		}
		let object: string;
		try {
			const bytes = decodeBase64(media.data);
			bytesRef.current = bytes;
			if (editorRefusesWebm && canDecodeHere(file.name)) {
				setRoute('decoder');
				setFailure(undefined);
				return;
			}
			object = URL.createObjectURL(new Blob([bytes], { type: media.mime }));
		} catch (error) {
			setRoute('exhausted');
			setFailure({
				kind: 'unknown',
				summary: `The file arrived but could not be handed to the player: ${errorMessage(error)}`,
				advice: [OPEN_IN_EDITOR_ADVICE]
			});
			return;
		}
		setBlobUrl(object);
		setRoute('blob');
		setFailure(undefined);
	}, [route, media, file.name]);

	// The converted bytes landed: the same two routes again, on those. Or the
	// host could not convert, and that ends it.
	useEffect(() => {
		if (route !== 'converting' || !converted) {
			return;
		}
		if ('error' in converted) {
			setRoute('exhausted');
			setFailure({
				kind: 'format',
				summary: `The editor cannot play this recording (${refusalRef.current}), and converting it to VP8 failed: ${converted.error}`,
				advice: FORMAT_ADVICE
			});
			return;
		}
		let object: string;
		try {
			const bytes = decodeBase64(converted.data);
			bytesRef.current = bytes;
			setUsingConverted(true);
			if (editorRefusesWebm && canDecodeHere('converted.webm')) {
				setRoute('decoder');
				setFailure(undefined);
				return;
			}
			object = URL.createObjectURL(new Blob([bytes], { type: converted.mime }));
		} catch (error) {
			setRoute('exhausted');
			setFailure({
				kind: 'unknown',
				summary: `The converted file arrived but could not be handed to the player: ${errorMessage(error)}`,
				advice: [OPEN_IN_EDITOR_ADVICE]
			});
			return;
		}
		setBlobUrl(object);
		setRoute('blob');
		setFailure(undefined);
	}, [route, converted]);

	/**
	 * The last route: ask the host for a VP8 copy. False when that was already
	 * the route that failed — a conversion is tried once.
	 */
	const convert = (refusal: string): boolean => {
		if (usingConverted) {
			return false;
		}
		refusalRef.current = refusal;
		setFailure(undefined);
		setRoute('converting');
		// The conversion may already be here from an earlier mount of this file.
		if (!converted) {
			onLoadConverted();
		}
		return true;
	};

	// A blob url holds its bytes until revoked; the figure going away is the cue.
	useEffect(() => {
		if (!blobUrl) {
			return;
		}
		return () => URL.revokeObjectURL(blobUrl);
	}, [blobUrl]);

	// Every route is spent: ask the player what it claims to play.
	useEffect(() => {
		if (failure?.kind !== 'format' || probe) {
			return;
		}
		let live = true;
		void probePlayer().then((result) => {
			if (live) {
				setProbe(result);
			}
		});
		return () => {
			live = false;
		};
	}, [failure, probe]);

	const onError = (event: SyntheticEvent<HTMLVideoElement>) => {
		const error = event.currentTarget.error;
		const code = error?.code;
		const message = error?.message ? error.message : undefined;
		if (route === 'loader') {
			const described = describeMediaFailure(code, message, false);
			setFailure(described);
			if (described.kind !== 'aborted') {
				setRoute('fetching');
				// The bytes may already be here from an earlier mount of this file.
				if (!media) {
					onLoadMedia();
				}
			}
			return;
		}
		if (route === 'blob') {
			const described = describeMediaFailure(code, message, true);
			if (described.kind === 'aborted') {
				setFailure(described);
			} else if (bytesRef.current && canDecodeHere(decodeName)) {
				editorRefusesWebm = true;
				setFailure(undefined);
				setRoute('decoder');
			} else if (!convert(message ?? described.summary)) {
				setFailure(described);
				setRoute('exhausted');
			}
		}
	};

	const onDecoderFailure = (reason: string) => {
		if (convert(reason)) {
			return;
		}
		setRoute('exhausted');
		setFailure({
			kind: 'format',
			summary: `The editor’s player refused the file and BFAST’s own decoder could not play it either, even converted to VP8 (${reason}).`,
			advice: FORMAT_ADVICE
		});
	};

	const converting = usingConverted ? ' · converted to VP8 with ffmpeg on the extension host' : '';
	const note =
		route === 'blob'
			? converting || ' · loaded directly from the extension host'
			: route === 'decoder'
				? `${converting} · played by BFAST’s own decoder: the editor’s player refused this file`
				: '';

	return (
		<figure className="test-run-video">
			{route === 'converting' ? (
				<p className="test-run-none" role="status">
					The editor has no decoder for this recording ({refusalRef.current}). Converting it to VP8 with ffmpeg on
					the extension host…
				</p>
			) : route === 'decoder' && bytesRef.current ? (
				<WebCodecsPlayer bytes={bytesRef.current} name={file.name} onFailure={onDecoderFailure} />
			) : (
				<video
					controls
					playsInline
					preload={eager || blobUrl ? 'metadata' : 'none'}
					src={blobUrl ?? url}
					onError={onError}
				/>
			)}
			{failure && (
				<div className="test-run-video-error" role="status">
					<p className="detail-error">{failure.summary}</p>
					<ul className="test-run-video-advice">
						{failure.advice.map((line, index) => (
							<li key={index}>{line}</li>
						))}
					</ul>
					{failure.kind === 'format' && probe && (
						<p className="test-run-video-probe">
							{probeSentence(probe)} {probeVerdict(probe, file.name)}
						</p>
					)}
				</div>
			)}
			<figcaption>
				{file.name}
				{caption ? ` · ${caption}` : ''}
				{file.size !== undefined ? ` · ${formatBytes(file.size)}` : ''}
				{note}{' '}
				<button type="button" className="scan-issue-location" title="Opens with VS Code's media preview" onClick={onOpen}>
					Open in editor
				</button>
			</figcaption>
		</figure>
	);
}

function FileRow({
	file,
	present,
	canOpen,
	opensWith,
	onOpen,
	onReveal
}: {
	file: TestRunFile;
	/** On disk — Reveal works whatever the name; Open needs a name BFAST would write. */
	present: boolean;
	canOpen: boolean;
	opensWith: string;
	onOpen: () => void;
	onReveal: () => void;
}) {
	const text = evidenceKind(file.name) === 'text';
	return (
		<div className={file.missing ? 'test-run-file is-missing' : 'test-run-file'}>
			<span className="test-run-file-name">{file.name}</span>
			{file.size !== undefined && <span className="test-run-meta">{formatBytes(file.size)}</span>}
			{file.missing ? (
				<span className="test-run-meta">not on this machine</span>
			) : (
				<>
					{canOpen && (
						<button
							type="button"
							className="scan-issue-location"
							title={text ? 'Opens in an editor tab' : `Opens with ${opensWith}`}
							onClick={onOpen}
						>
							Open
						</button>
					)}
					{present && (
						<button type="button" className="scan-issue-location" onClick={onReveal}>
							Reveal
						</button>
					)}
				</>
			)}
		</div>
	);
}

export function formatTime(timestamp: string): string {
	const date = new Date(timestamp);
	return Number.isNaN(date.getTime()) ? timestamp : date.toLocaleString();
}
