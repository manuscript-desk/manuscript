# AI Tells Checklist for Academic Prose

Use this reference to audit every paragraph before saving it to `thesis/prose/`.

## 1. Banned vocabulary and plain replacements

| Avoid | Replace with |
| --- | --- |
| delve into | examine, measure, test |
| underscore, highlight | show, indicate, confirm |
| showcase | report, present, plot |
| pivotal, crucial, paramount | necessary, primary, limiting |
| interplay | interaction, coupling, trade-off |
| landscape, realm | literature, setting, domain |
| multifaceted, intricate | multi-part, coupled, or name the exact factors |
| utilise, leverage | use |
| facilitate | allow, enable |
| robust (without a metric) | name the perturbation and measured drop |
| seamless, holistic | delete or state the exact interface |

## 2. Structural patterns to rewrite

### Contrastive formula

- Weak: `Not only did halide passivation reduce trap density, but it also improved thermal stability across fabrication runs.`
- Direct: `Halide passivation cut trap density by 38\% and extended T_{80} lifetime by 420 hours.`

### Trailing participle padding

- Weak: `The model uses group-disjoint folds, ensuring realistic out-of-distribution evaluation and preventing data leakage.`
- Direct: `All folds are split at the batch level so samples from one fabrication run never appear in both training and test sets.`

### Forced rule of three

- Weak: `Encapsulation barriers must be durable, transparent and commercially scalable.`
- Direct: `Encapsulation barriers fail under damp-heat testing when water-vapour transmission exceeds 10^{-4}\,\mathrm{g\,m^{-2}\,day^{-1}} or optical transmittance drops below 92\%.`

### Synonym cycling

- Weak: `The encoder maps 10-second windows. This architecture aggregates tokens across sensors. The resulting framework predicts failure probability.`
- Direct: `The encoder maps 10-second windows to token sequences, pools across sensors and predicts failure probability.`

### Throat-clearing and generic endings

- Delete openings such as `In recent years, there has been growing interest in...` and `It is worth noting that...`.
- Delete endings such as `Overall, this represents a promising step forward.`
- Start with the specific physical or technical constraint, and finish with the concrete next requirement or measured limit.

## 3. Examiner test

Ask three questions for every paragraph before keeping it.

1. Could an examiner point to a claim here and ask `Where is the number or citation?`
2. Could this sentence be pasted into an unrelated thesis without changing a word?
3. Does every technical term keep the same name and symbol used in `thesis/plans/` and the Experiment Map?
