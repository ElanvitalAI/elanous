// SKYDIVE-DRAWS-IN-AN-APP — one empty slide in a new file. The hand draws in this file only, never in one the person already has.
import { closeSync, openSync, writeFileSync } from 'node:fs';

/** The slide in points: PowerPoint and Keynote both open it at this size. */
export const SLIDE = { width: 1280, height: 720 } as const; // not-policy: a wide slide, 16:9
const EMU = 12_700; // not-policy: one point in the units of the file format
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n', OFFICE = 'http://schemas.openxmlformats.org';
const NAMES = `xmlns:a="${OFFICE}/drawingml/2006/main" xmlns:r="${OFFICE}/officeDocument/2006/relationships" xmlns:p="${OFFICE}/presentationml/2006/main"`;
const EMPTY = '<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree>';
const links = (...rows: readonly (readonly [string, string])[]) => `${HEAD}<Relationships xmlns="${OFFICE}/package/2006/relationships">${rows.map(([kind, to], i) => `<Relationship Id="rId${i + 1}" Type="${OFFICE}/officeDocument/2006/relationships/${kind}" Target="${to}"/>`).join('')}</Relationships>`;
const fill = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>', line = `<a:ln w="9525">${fill}</a:ln>`, effect = '<a:effectStyle><a:effectLst/></a:effectStyle>';
const font = '<a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/>';
const centred = '<a:lvl1pPr algn="ctr"><a:defRPr sz="2000"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill></a:defRPr></a:lvl1pPr>';
const colour = (name: string, value: string) => `<a:${name}><a:srgbClr val="${value}"/></a:${name}>`;

function parts(): Readonly<Record<string, string>> {
  const type = (path: string, kind: string) => `<Override PartName="/ppt/${path}.xml" ContentType="application/vnd.openxmlformats-officedocument.${kind}+xml"/>`;
  return {
    '[Content_Types].xml': `${HEAD}<Types xmlns="${OFFICE}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>`
      + type('presentation', 'presentationml.presentation.main') + type('slideMasters/slideMaster1', 'presentationml.slideMaster') + type('slideLayouts/slideLayout1', 'presentationml.slideLayout')
      + type('slides/slide1', 'presentationml.slide') + type('theme/theme1', 'theme') + '</Types>',
    '_rels/.rels': links(['officeDocument', 'ppt/presentation.xml']),
    'ppt/presentation.xml': `${HEAD}<p:presentation ${NAMES}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst>`
      + `<p:sldSz cx="${SLIDE.width * EMU}" cy="${SLIDE.height * EMU}"/><p:notesSz cx="${SLIDE.height * EMU}" cy="${SLIDE.width * EMU}"/><p:defaultTextStyle>${centred}</p:defaultTextStyle></p:presentation>`,
    'ppt/_rels/presentation.xml.rels': links(['slideMaster', 'slideMasters/slideMaster1.xml'], ['slide', 'slides/slide1.xml'], ['theme', 'theme/theme1.xml']),
    'ppt/slideMasters/slideMaster1.xml': `${HEAD}<p:sldMaster ${NAMES}><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>${EMPTY}</p:cSld>`
      + '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>'
      + '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle/><p:bodyStyle/><p:otherStyle>' + centred + '</p:otherStyle></p:txStyles></p:sldMaster>',
    'ppt/slideMasters/_rels/slideMaster1.xml.rels': links(['slideLayout', '../slideLayouts/slideLayout1.xml'], ['theme', '../theme/theme1.xml']),
    'ppt/slideLayouts/slideLayout1.xml': `${HEAD}<p:sldLayout ${NAMES} type="blank"><p:cSld name="Blank">${EMPTY}</p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`,
    'ppt/slideLayouts/_rels/slideLayout1.xml.rels': links(['slideMaster', '../slideMasters/slideMaster1.xml']),
    'ppt/slides/slide1.xml': `${HEAD}<p:sld ${NAMES}><p:cSld>${EMPTY}</p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`,
    'ppt/slides/_rels/slide1.xml.rels': links(['slideLayout', '../slideLayouts/slideLayout1.xml']),
    'ppt/theme/theme1.xml': `${HEAD}<a:theme xmlns:a="${OFFICE}/drawingml/2006/main" name="Plain"><a:themeElements><a:clrScheme name="Plain">`
      + colour('dk1', '1F2430') + colour('lt1', 'FFFFFF') + colour('dk2', '1F2430') + colour('lt2', 'EEF1F6') + colour('accent1', '2F6BFF') + colour('accent2', '2E9E5B') + colour('accent3', 'E08A00')
      + colour('accent4', 'D64545') + colour('accent5', '6B4EE6') + colour('accent6', '8A93A6') + colour('hlink', '2F6BFF') + colour('folHlink', '6B4EE6')
      + `</a:clrScheme><a:fontScheme name="Plain"><a:majorFont>${font}</a:majorFont><a:minorFont>${font}</a:minorFont></a:fontScheme><a:fmtScheme name="Plain">`
      + `<a:fillStyleLst>${fill.repeat(3)}</a:fillStyleLst><a:lnStyleLst>${line.repeat(3)}</a:lnStyleLst><a:effectStyleLst>${effect.repeat(3)}</a:effectStyleLst><a:bgFillStyleLst>${fill.repeat(3)}</a:bgFillStyleLst>`
      + '</a:fmtScheme></a:themeElements>'
      // Words of a new shape stand in its middle.
      + '<a:objectDefaults><a:spDef><a:spPr><a:ln w="25400"/></a:spPr><a:bodyPr anchor="ctr"/><a:lstStyle>' + centred + '</a:lstStyle></a:spDef><a:lnDef><a:spPr><a:ln w="25400"/></a:spPr><a:bodyPr/><a:lstStyle/></a:lnDef></a:objectDefaults></a:theme>',
  };
}

/** Makes the file. One that took the name in the meantime is left alone. */
export async function writeBlankSlides(path: string): Promise<void> {
  const { default: Zip } = await import('jszip');
  const zip = new Zip();
  for (const [name, text] of Object.entries(parts())) zip.file(name, text);
  const data = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }), fd = openSync(path, 'wx');
  try { writeFileSync(fd, data); } finally { closeSync(fd); }
}
