// The effort picker — one component for the settings form, the board's AI panel
// and the generate tab, beside `ModelSelect` for the same reason.

import {
	EFFORT_LABEL,
	effortLevels,
	isEffortLevel,
	modelLabel,
	type EffortLevel
} from '../../settings/models';

interface EffortSelectProps {
	id: string;
	/** The current pick; `undefined` is the first entry, `defaultLabel`. */
	value?: EffortLevel;
	defaultLabel: string;
	/** The model the run will use, which decides the levels on offer. */
	model?: string;
	className?: string;
	disabled?: boolean;
	onChange: (value: EffortLevel | undefined) => void;
}

/** "Default — High", or what an unset setting really means. */
export function defaultEffortLabel(effort: EffortLevel | undefined): string {
	return `Default — ${effort ? EFFORT_LABEL[effort] : 'provider default'}`;
}

export function EffortSelect({
	id,
	value,
	defaultLabel,
	model,
	className,
	disabled,
	onChange
}: EffortSelectProps) {
	const levels = effortLevels(model);

	// Said rather than hidden, and the pick is left alone: going back to another
	// model brings it back.
	if (levels.length === 0) {
		return (
			<select id={id} className={className} disabled value="">
				<option value="">{modelLabel(model)} does not take an effort level</option>
			</select>
		);
	}

	return (
		<select
			id={id}
			className={className}
			disabled={disabled}
			value={value ?? ''}
			onChange={(event) =>
				onChange(isEffortLevel(event.target.value) ? event.target.value : undefined)
			}
		>
			<option value="">{defaultLabel}</option>
			{levels.map((level) => (
				<option key={level} value={level}>
					{EFFORT_LABEL[level]}
				</option>
			))}
			{/* A pick from another model that this one does not have: Claude Code
			    lowers it, so it is shown as what it is rather than as "Default". */}
			{value !== undefined && !levels.includes(value) && (
				<option value={value}>{EFFORT_LABEL[value]} — lowered for this model</option>
			)}
		</select>
	);
}
