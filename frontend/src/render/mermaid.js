import { isDarkTheme, readFontScale, resolveColor } from './theme';

// Mermaid loading, theming and drawing for MermaidBlock. Mermaid loads on the
// first diagram, themed with the Ledger tokens: warm monochrome surfaces, the
// block palette for accents, IBM Plex.

let mermaidPromise = null;
let queue = Promise.resolve();
let seq = 0;

const loadMermaid = () => (mermaidPromise ||= import('mermaid').then((m) => m.default));

function themeVariables(dark, fs = 1) {
  const c = (name) => resolveColor(`var(${name})`);
  const ink = c('--ink');
  const muted = c('--muted');
  const line = c('--line-strong');
  const canvas = c('--canvas');
  const panel = c('--panel');
  const raised = c('--raised');
  const accents = ['--c1', '--c2', '--c3', '--c4', '--c5'].map(c);
  const pies = Object.fromEntries(accents.map((v, i) => [`pie${i + 1}`, v]));
  const scales = Object.fromEntries(accents.map((v, i) => [`cScale${i}`, v]));
  return {
    darkMode: dark,
    background: canvas,
    fontFamily: '"IBM Plex Sans", ui-sans-serif, system-ui, sans-serif',
    fontSize: `${Math.round(14 * fs)}px`,
    primaryColor: raised,
    primaryTextColor: ink,
    primaryBorderColor: accents[0],
    secondaryColor: panel,
    secondaryTextColor: ink,
    secondaryBorderColor: line,
    tertiaryColor: panel,
    tertiaryTextColor: ink,
    tertiaryBorderColor: line,
    mainBkg: raised,
    nodeBorder: accents[0],
    nodeTextColor: ink,
    textColor: ink,
    titleColor: ink,
    lineColor: muted,
    defaultLinkColor: muted,
    edgeLabelBackground: canvas,
    clusterBkg: panel,
    clusterBorder: line,
    noteBkgColor: panel,
    noteTextColor: ink,
    noteBorderColor: line,
    actorBkg: raised,
    actorBorder: accents[0],
    actorTextColor: ink,
    actorLineColor: line,
    signalColor: ink,
    signalTextColor: ink,
    labelBoxBkgColor: raised,
    labelBoxBorderColor: line,
    labelTextColor: ink,
    loopTextColor: ink,
    activationBkgColor: panel,
    activationBorderColor: line,
    sequenceNumberColor: canvas,
    pieStrokeColor: canvas,
    pieOuterStrokeColor: line,
    pieTitleTextColor: ink,
    pieSectionTextColor: canvas,
    pieLegendTextColor: ink,
    ...pies,
    ...scales,
    git0: accents[0],
    git1: accents[1],
    git2: accents[2],
    git3: accents[3],
    taskBkgColor: raised,
    taskBorderColor: accents[0],
    activeTaskBkgColor: accents[0],
    activeTaskBorderColor: accents[0],
    doneTaskBkgColor: panel,
    doneTaskBorderColor: line,
    critBkgColor: c('--warning'),
    critBorderColor: c('--warning'),
    todayLineColor: c('--warning'),
    gridColor: line,
    sectionBkgColor: panel,
    altSectionBkgColor: canvas,
    sectionBkgColor2: panel,
    taskTextColor: ink,
    taskTextDarkColor: ink,
    taskTextLightColor: canvas,
    taskTextOutsideColor: ink,
    attributeBackgroundColorOdd: raised,
    attributeBackgroundColorEven: panel,
  };
}

// Mermaid has one global config, so drawings are made one at a time.
export function renderMermaid(code) {
  const job = queue.then(async () => {
    const mermaid = await loadMermaid();
    const dark = isDarkTheme();
    const fs = readFontScale();
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      theme: 'base',
      darkMode: dark,
      htmlLabels: false,
      fontFamily: '"IBM Plex Sans", ui-sans-serif, system-ui, sans-serif',
      flowchart: { htmlLabels: false, padding: 12, nodeSpacing: 40, rankSpacing: 48 },
      sequence: {
        mirrorActors: false,
        width: 120,
        height: 40,
        actorMargin: 40,
        boxMargin: 8,
        messageMargin: 32,
        actorFontSize: Math.round(14 * fs),
        messageFontSize: Math.round(13 * fs),
        noteFontSize: Math.round(13 * fs),
      },
      themeVariables: themeVariables(dark, fs),
    });
    const id = `mermaid-${++seq}`;
    try {
      const { svg } = await mermaid.render(id, code);
      return svg;
    } finally {
      // A failed render leaves its scratch element behind.
      document.getElementById(id)?.remove();
      document.getElementById(`d${id}`)?.remove();
    }
  });
  queue = job.catch(() => {});
  return job;
}

export function svgSize(svg) {
  const m = String(svg).match(/viewBox="[\d.-]+[\s,]+[\d.-]+[\s,]+([\d.]+)[\s,]+([\d.]+)"/);
  return m ? { width: Number(m[1]), height: Number(m[2]) } : { width: 800, height: 600 };
}

