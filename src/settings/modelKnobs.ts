// The dials a run has besides its model, and which of them exist yet.
//
// Listed the way `codingAgents.ts` lists the agents: a planned one is shown as
// "coming soon" rather than left out, so its absence reads as a plan and not as
// a gap. docs/ai/effort.md §The other knobs is the spec. Node-free: the settings
// form bundles it.

export interface ModelKnob {
	id: string;
	label: string;
	hint: string;
	available: boolean;
}

export const MODEL_KNOBS: readonly ModelKnob[] = [
	{
		id: 'effort',
		label: 'Effort',
		hint: 'how hard the model thinks before it answers',
		available: true
	},
	{
		id: 'thinking-budget',
		label: 'Thinking budget',
		hint: 'a fixed token budget instead of adaptive thinking',
		available: false
	},
	{
		id: 'fast-mode',
		label: 'Fast mode',
		hint: 'the same model with faster output, where the account allows it',
		available: false
	}
];
