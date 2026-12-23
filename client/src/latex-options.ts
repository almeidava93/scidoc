/** What common options of LaTeX styles do, by name, in the order to show them. Styles choose their own names, so any other stays unexplained. */
const known: Record<string, [label: string, description?: string]> = {
  final: ["Final version", "For an accepted paper. Usually shows the authors."],
  accepted: ["Accepted version", "For an accepted paper. Usually shows the authors."],
  cameraready: ["Final version", "For an accepted paper. Usually shows the authors."],
  preprint: ["Preprint", "For sharing before publication, such as on arXiv."],
  review: ["Review version", "For reviewers, often with wider spacing or line numbers."],
  peerreview: ["Peer review version", "For reviewers, with a separate cover page."],
  anonymous: ["Hide the authors", "For double-blind review."],
  nonanonymous: ["Show the authors", "Even in a version for review."],
  main: ["Main track"],
  position: ["Position paper track"],
  eandd: ["Evaluations and datasets track"],
  creativeai: ["Creative AI track"],
  education: ["Education track"],
  sglblindworkshop: ["Workshop, single-blind", "Reviewers see the authors."],
  dblblindworkshop: ["Workshop, double-blind", "Hides the authors from reviewers."],
  conference: ["Conference paper"],
  journal: ["Journal paper"],
  technote: ["Technical note"],
  onecolumn: ["One column"],
  twocolumn: ["Two columns"],
  draft: ["Draft", "For working copies. May leave figures out."],
  nonatbib: ["Without natbib", "Leaves out the natbib citation package. Rarely needed."],
};

const order = Object.keys(known);

/** Puts the options in the order above, and any other after them. */
export function sortOptions(options: string[]) {
  const rank = (option: string) => order.includes(option) ? order.indexOf(option) : order.length;
  return [...options].sort((one, other) => rank(one) - rank(other));
}

export function describeOption(option: string): { label: string; description?: string } | undefined {
  const size = /^(\d{1,2})pt$/u.exec(option);
  if (size) return { label: `${size[1]} pt text` };
  const found = Object.hasOwn(known, option) ? known[option] : undefined;
  return found && { label: found[0], description: found[1] };
}
