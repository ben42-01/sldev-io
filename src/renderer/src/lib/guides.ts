import { docGroups, docs, type DocGroup, type DocPage } from '@website/content/docs'

/** The website's guides as the app shows them: without what only someone who doesn't have it yet needs. */
export const guides: DocPage[] = docs.map((d) => ({ ...d, summary: d.appSummary ?? d.summary, sections: d.sections.filter((s) => !s.webOnly) }))

export const guideGroups: DocGroup[] = docGroups.map((g) => ({ ...g, blurb: g.appBlurb ?? g.blurb, pages: g.pages.map((p) => guides[docs.indexOf(p)]) }))
