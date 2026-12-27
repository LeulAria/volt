/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';

/** The files whose tools `@` offers in the box that comments on them. */
export type FileToolKind = 'sheet' | 'slides' | 'doc' | 'pdf' | 'markdown' | 'video';

/** One thing an agent can do to a file, picked with `@` in a comment on it. */
export interface IFileTool {
	readonly id: string;
	/** On the row and on the chip; reads as part of a sentence ("add a Pivot Table by region"). */
	readonly label: string;
	readonly detail?: string;
	readonly icon: ThemeIcon;
	/** For the agent, the same in every language: the exact step, so it can make the change in its first call. */
	readonly how: string;
}

export interface IFileToolGroup {
	readonly title: string;
	readonly tools: readonly IFileTool[];
}

const EDIT = 'office_edit step ';

function sheetTools(): IFileToolGroup[] {
	return [
		{
			title: localize('fileTools.insert', "Insert"), tools: [
				{ id: 'chart', label: localize('fileTools.chart', "Chart"), detail: localize('fileTools.chartDetail', "Column, line, pie, scatter"), icon: Codicon.graph, how: `${EDIT}{"do":"chart","args":{"sheet":"S","type":"column","title":"T","categories":"S!A4:A7","series":[{"name":"N","values":"S!B4:B7"}],"at":"F2:M18"}} (types: column, bar, line, area, pie, doughnut, scatter; "stacked":true)` },
				{ id: 'pivot', label: localize('fileTools.pivot', "Pivot Table"), detail: localize('fileTools.pivotDetail', "Summarize rows by any field"), icon: Codicon.groupByRefType, how: `${EDIT}{"do":"pivot","args":{"sheet":"Pivot","at":"A3","source":"S!A1:H49","rows":["Region"],"columns":["Status"],"values":[{"field":"Revenue","summary":"sum"}]}}; addSheet first when the sheet is new` },
				{ id: 'table', label: localize('fileTools.table', "Table"), detail: localize('fileTools.tableDetail', "Styled, with filters"), icon: Codicon.table, how: `${EDIT}{"do":"createTable","args":{"sheet":"S","range":"A1:H49","hasHeader":true,"styleName":"TableStyleMedium2"}}` },
				{ id: 'sparkline', label: localize('fileTools.sparkline', "Sparklines"), detail: localize('fileTools.sparklineDetail', "Small trends in cells"), icon: Codicon.pulse, how: `${EDIT}{"do":"createSparklineGroup","args":{"sheet":"S","source":"S!B2:G9","locations":"H2:H9"}}` },
				{ id: 'slicer', label: localize('fileTools.slicer', "Slicer"), detail: localize('fileTools.slicerDetail', "Buttons that filter a table"), icon: Codicon.listFilter, how: `${EDIT}{"do":"insertSlicer","args":{"sheet":"S","source":{"kind":"table","table":"Table1","column":"Region"}}} (createTable first if there is none)` },
				{ id: 'rows', label: localize('fileTools.rows', "Rows or Columns"), icon: Codicon.splitVertical, how: `${EDIT}insertRows / deleteRows {"sheet":"S","at":3,"count":1} or insertColumns / deleteColumns (numbers from 0), then setCells` },
				{ id: 'sheet', label: localize('fileTools.newSheet', "New Sheet"), icon: Codicon.newFile, how: `${EDIT}{"do":"addSheet","args":{"name":"Summary"}}, then setCells` },
			],
		},
		{
			title: localize('fileTools.calculate', "Calculate"), tools: [
				{ id: 'formula', label: localize('fileTools.formula', "Formula"), detail: localize('fileTools.formulaDetail', "Excel and Google Sheets functions"), icon: Codicon.symbolOperator, how: `${EDIT}{"do":"setCells","args":{"sheet":"S","cells":{"B9":"=SUM(B2:B8)"}}}: write formulas, not computed values` },
				{ id: 'clean', label: localize('fileTools.clean', "Clean Up Data"), detail: localize('fileTools.cleanDetail', "Spaces, dates, numbers as text"), icon: Codicon.wand, how: `read the range with office_read, then ${EDIT}setCells with the fixed values (trimmed text, real dates and numbers) and applyStyle for their numFmt; keep every row` },
				{ id: 'duplicates', label: localize('fileTools.duplicates', "Remove Duplicates"), icon: Codicon.clearAll, how: `${EDIT}{"do":"removeDuplicates","args":{"sheet":"S","range":"A1:H49","columns":[],"hasHeader":true}}` },
				{ id: 'subtotal', label: localize('fileTools.subtotal', "Subtotals"), icon: Codicon.listTree, how: `${EDIT}{"do":"applySubtotal","args":{"sheet":"S","range":"A1:H49","options":{"atEachChangeIn":0,"fn":"SUM","addSubtotalTo":[3]}}} (columns from 0; sort by the group first)` },
			],
		},
		{
			title: localize('fileTools.organize', "Organize"), tools: [
				{ id: 'sort', label: localize('fileTools.sort', "Sort"), icon: Codicon.sortPrecedence, how: `${EDIT}{"do":"sort","args":{"sheet":"S","range":"A2:H49","keys":[{"col":3,"descending":true}],"hasHeader":false}} (columns from 0)` },
				{ id: 'filter', label: localize('fileTools.filter', "Filter"), icon: Codicon.filter, how: `${EDIT}{"do":"setAutoFilter","args":{"sheet":"S","range":"A1:H49"}}, then filterColumn {"sheet":"S","col":1,"values":["East"]}` },
				{ id: 'validation', label: localize('fileTools.validation', "Drop-down List"), detail: localize('fileTools.validationDetail', "Only allowed values"), icon: Codicon.checklist, how: `${EDIT}{"do":"setDataValidation","args":{"sheet":"S","range":"C2:C49","validation":{"ranges":[],"type":"list","formula1":"\\"Open,Won,Lost\\"","showDropDown":true,"showErrorMessage":true}}}` },
				{ id: 'freeze', label: localize('fileTools.freeze', "Freeze Rows or Columns"), icon: Codicon.pin, how: `${EDIT}{"do":"setFreeze","args":{"sheet":"S","freeze":{"rows":1,"cols":0}}}` },
				{ id: 'protect', label: localize('fileTools.protect', "Protect Sheet"), icon: Codicon.lock, how: `${EDIT}{"do":"setSheetProtection","args":{"sheet":"S","protection":{"sheet":true}}}` },
			],
		},
		{
			title: localize('fileTools.format', "Format"), tools: [
				{ id: 'style', label: localize('fileTools.cellStyle', "Cell Style"), detail: localize('fileTools.cellStyleDetail', "Colors, borders, number format"), icon: Codicon.paintcan, how: `${EDIT}{"do":"applyStyle","args":{"sheet":"S","ranges":"A1:H1","patch":{"font":{"bold":true,"color":{"rgb":"FFFFFF"}},"fill":{"type":"pattern","pattern":"solid","fgColor":{"rgb":"1F4E79"}},"numFmt":"$#,##0","alignment":{"horizontal":"center"}}}}` },
				{ id: 'conditional', label: localize('fileTools.conditional', "Conditional Formatting"), detail: localize('fileTools.conditionalDetail', "Colors that follow the values"), icon: Codicon.symbolColor, how: `${EDIT}{"do":"addConditionalFormat","args":{"sheet":"S","format":{"ranges":["B2:B49"],"rules":[{"type":"cellIs","operator":"lessThan","formulas":["0"],"priority":1,"style":{"font":{"color":{"rgb":"C00000"}}}}]}}} (also colorScale {"thresholds":[{"type":"min"},{"type":"max"}],"colors":[{"rgb":"FFFFFF"},{"rgb":"63BE7B"}]})` },
				{ id: 'merge', label: localize('fileTools.merge', "Merge Cells"), icon: Codicon.merge, how: `${EDIT}{"do":"merge","args":{"sheet":"S","range":"A1:H1","mode":"center"}}` },
				{ id: 'width', label: localize('fileTools.width', "Fit Column Width"), icon: Codicon.arrowBoth, how: `${EDIT}{"do":"setColumnWidth","args":{"sheet":"S","cols":[0,1,2],"width":"auto"}} (columns from 0)` },
			],
		},
	];
}

function slidesTools(): IFileToolGroup[] {
	return [
		{
			title: localize('fileTools.insert', "Insert"), tools: [
				{ id: 'slide', label: localize('fileTools.slide', "New Slide"), icon: Codicon.newFile, how: `${EDIT}{"do":"add_slide","args":{"insertAfterIndex":2}} (from 0), then add_element for its content in the same call` },
				{ id: 'text', label: localize('fileTools.textBox', "Text Box"), icon: Codicon.symbolKey, how: `${EDIT}{"do":"add_element","args":{"slideIndex":0,"type":"text","x":80,"y":60,"width":600,"height":80,"text":"T","fontSize":32,"bold":true}} (1280 x 720)` },
				{ id: 'chart', label: localize('fileTools.chart', "Chart"), detail: localize('fileTools.slideChartDetail', "Stays editable"), icon: Codicon.graph, how: `${EDIT}{"do":"create_chart","args":{"slideIndex":0,"chartType":"bar","x":120,"y":160,"width":800,"height":440,"title":"T","categories":["Q1","Q2"],"series":[{"name":"N","values":[1,2]}]}}` },
				{ id: 'table', label: localize('fileTools.table', "Table"), icon: Codicon.table, how: `${EDIT}{"do":"add_element","args":{"slideIndex":0,"type":"table",...}} then update_table_cells {"slideIndex":0,"elementId":"id","cells":[{"row":0,"col":0,"text":"Name"}]}` },
				{ id: 'image', label: localize('fileTools.picture', "Picture"), icon: Codicon.fileMedia, how: `${EDIT}{"do":"add_element","args":{"slideIndex":0,"type":"image","x":80,"y":80,"width":400,"height":300,"imageData":{"$file":"logo.png"}}}` },
				{ id: 'shape', label: localize('fileTools.shape', "Shape"), icon: Codicon.symbolMisc, how: `${EDIT}{"do":"add_element","args":{"slideIndex":0,"type":"shape","shapeType":"roundRect","x":80,"y":80,"width":300,"height":160,"fillColor":"#1F4E79"}}` },
			],
		},
		{
			title: localize('fileTools.design', "Design"), tools: [
				{ id: 'redesign', label: localize('fileTools.redesign', "Redesign Slide"), detail: localize('fileTools.redesignDetail', "Same words, better layout"), icon: Codicon.wand, how: `read the slide (office_read get_slide and picture), then one ${EDIT}list of update_element / add_element / delete_elements with "look" on that slide; keep its facts` },
				{ id: 'theme', label: localize('fileTools.theme', "Theme"), detail: localize('fileTools.themeDetail', "Colors and fonts of the whole deck"), icon: Codicon.symbolColor, how: `${EDIT}{"do":"apply_theme_preset","args":{"presetName":"MODERN_BLUE"}} (OFFICE, MODERN_BLUE, EARTH, MONOCHROME, VIBRANT, CORPORATE, MINIMAL, DARK), or update_theme_colors / update_theme_fonts {"majorFont":"Inter","minorFont":"Inter"}` },
				{ id: 'align', label: localize('fileTools.align', "Align and Layer"), icon: Codicon.layout, how: `${EDIT}{"do":"arrange_elements","args":{"slideIndex":0,"action":"align","elementIds":["a","b"],"alignment":"left"}} or {"action":"reorderLayer","elementId":"a","layerAction":"bringToFront"}` },
				{ id: 'background', label: localize('fileTools.background', "Background"), icon: Codicon.paintcan, how: `${EDIT}{"do":"update_slide_properties","args":{"slideIndex":0,"backgroundColor":"#101418"}}` },
			],
		},
		{
			title: localize('fileTools.present', "Present"), tools: [
				{ id: 'animation', label: localize('fileTools.animation', "Animation"), icon: Codicon.playCircle, how: `${EDIT}{"do":"set_element_animation","args":{"slideIndex":0,"elementId":"id","entrance":"fadeIn","durationMs":400,"order":0}}` },
				{ id: 'transition', label: localize('fileTools.transition', "Transition"), icon: Codicon.arrowSwap, how: `${EDIT}{"do":"set_slide_transition","args":{"slideIndex":0,"type":"fade","durationMs":500}}` },
				{ id: 'notes', label: localize('fileTools.notes', "Speaker Notes"), icon: Codicon.note, how: `${EDIT}{"do":"update_slide_properties","args":{"slideIndex":0,"notes":"..."}}` },
			],
		},
		{
			title: localize('fileTools.organize', "Organize"), tools: [
				{ id: 'duplicate', label: localize('fileTools.duplicateSlide', "Duplicate Slide"), icon: Codicon.copy, how: `${EDIT}{"do":"duplicate_slide","args":{"slideIndex":0}}` },
				{ id: 'reorder', label: localize('fileTools.reorderSlides', "Reorder Slides"), icon: Codicon.listOrdered, how: `${EDIT}reorder_slides with the new order of all slide indexes` },
				{ id: 'replace', label: localize('fileTools.replaceText', "Replace Text"), detail: localize('fileTools.everySlide', "On every slide"), icon: Codicon.replaceAll, how: `${EDIT}replace_text (find_text shows the places first)` },
			],
		},
	];
}

function documentTools(): IFileToolGroup[] {
	return [
		{
			title: localize('fileTools.write', "Write"), tools: [
				{ id: 'rewrite', label: localize('fileTools.rewrite', "Rewrite"), detail: localize('fileTools.rewriteDetail', "Same meaning, better words"), icon: Codicon.edit, how: `office_read docx_inspect for the paragraph and run, then ${EDIT}{"do":"docx_set_run_text","args":{"paragraphId":"id","runIndex":0,"text":"..."}}` },
				{ id: 'shorten', label: localize('fileTools.shorten', "Shorten"), icon: Codicon.fold, how: `docx_set_run_text with fewer words, same facts; docx_delete_paragraphs for whole paragraphs` },
				{ id: 'paragraph', label: localize('fileTools.paragraph', "New Paragraph"), detail: localize('fileTools.paragraphDetail', "Or a heading"), icon: Codicon.whitespace, how: `${EDIT}{"do":"docx_insert_paragraph","args":{"paragraphId":"id","position":"after","text":"...","style":"Heading 2"}}` },
				{ id: 'suggest', label: localize('fileTools.suggest', "Suggest Changes"), detail: localize('fileTools.suggestDetail', "Tracked, for you to accept"), icon: Codicon.gitPullRequestDraft, how: `${EDIT}{"do":"docx_suggest_run_text","args":{"suggestions":[{"paragraphId":"id","runIndex":0,"text":"..."}]}}: tracked changes, not direct edits` },
			],
		},
		{
			title: localize('fileTools.format', "Format"), tools: [
				{ id: 'format', label: localize('fileTools.textFormat', "Text Format"), detail: localize('fileTools.textFormatDetail', "Bold, color, font, highlight"), icon: Codicon.paintcan, how: `${EDIT}{"do":"docx_set_run_format","args":{"paragraphId":"id","runIndex":0,"set":{"bold":true,"color":"1F4E79","size":14}}}` },
				{ id: 'field', label: localize('fileTools.field', "Field"), detail: localize('fileTools.fieldDetail', "Date, page, mail merge"), icon: Codicon.symbolVariable, how: `${EDIT}{"do":"docx_insert_field","args":{"paragraphId":"id","runIndex":0,"offset":0,"instruction":"DATE"}}` },
				{ id: 'form', label: localize('fileTools.form', "Fill the Form"), icon: Codicon.checklist, how: `office_read docx_list_form_fields, then ${EDIT}docx_fill_form_fields {"values":{"<id>":"..."}}` },
				{ id: 'accept', label: localize('fileTools.accept', "Accept Tracked Changes"), icon: Codicon.checkAll, how: `${EDIT}docx_accept_revisions {}` },
			],
		},
	];
}

function pdfTools(): IFileToolGroup[] {
	return [
		{
			title: localize('fileTools.mark', "Mark Up"), tools: [
				{ id: 'highlight', label: localize('fileTools.highlight', "Highlight"), icon: Codicon.symbolColor, how: `${EDIT}{"do":"highlight","args":{"text":"exact words","page":1,"note":"why"}}` },
				{ id: 'note', label: localize('fileTools.note', "Note"), icon: Codicon.comment, how: `${EDIT}{"do":"comment","args":{"text":"exact words","note":"..."}}` },
				{ id: 'redact', label: localize('fileTools.cover', "Cover"), detail: localize('fileTools.coverDetail', "Hides it; the text stays in the file"), icon: Codicon.eyeClosed, how: `${EDIT}{"do":"redact","args":{"text":"exact words"}}: it only covers; tell the user what is under it stays in the file` },
			],
		},
		{
			title: localize('fileTools.change', "Change"), tools: [
				{ id: 'replace', label: localize('fileTools.replaceText', "Replace Text"), icon: Codicon.replace, how: `${EDIT}{"do":"replaceText","args":{"find":"old","replace":"new","page":1}}` },
				{ id: 'text', label: localize('fileTools.addText', "Add Text"), icon: Codicon.symbolKey, how: `${EDIT}{"do":"text","args":{"page":1,"x":72,"y":72,"text":"...","size":12}} (points from the top left)` },
				{ id: 'image', label: localize('fileTools.picture', "Picture"), detail: localize('fileTools.signature', "A logo or a signature"), icon: Codicon.fileMedia, how: `${EDIT}{"do":"image","args":{"page":1,"x":72,"y":600,"width":160,"file":{"$file":"signature.png"}}}` },
				{ id: 'form', label: localize('fileTools.form', "Fill the Form"), icon: Codicon.checklist, how: `${EDIT}{"do":"fillForm","args":{"fields":{"Name":"Ada"}}}` },
			],
		},
		{
			title: localize('fileTools.pages', "Pages"), tools: [
				{ id: 'pages', label: localize('fileTools.reorderPages', "Move, Rotate or Delete Pages"), icon: Codicon.files, how: `${EDIT}movePage {"from":3,"to":1}, rotate {"pages":[2],"degrees":90}, deletePages {"pages":[4]} (from 1)` },
				{ id: 'merge', label: localize('fileTools.mergePdf', "Merge a PDF"), icon: Codicon.merge, how: `${EDIT}{"do":"merge","args":{"file":{"$file":"b.pdf"},"after":3}}` },
				{ id: 'numbers', label: localize('fileTools.pageNumbers', "Page Numbers"), icon: Codicon.symbolNumeric, how: `${EDIT}{"do":"pageNumbers","args":{"start":1}}` },
				{ id: 'watermark', label: localize('fileTools.watermark', "Watermark"), icon: Codicon.circleLarge, how: `${EDIT}{"do":"watermark","args":{"text":"DRAFT"}}` },
			],
		},
	];
}

function markdownTools(): IFileToolGroup[] {
	const edit = 'edit the Markdown file in place, only this part: ';
	return [
		{
			title: localize('fileTools.write', "Write"), tools: [
				{ id: 'rewrite', label: localize('fileTools.rewrite', "Rewrite"), detail: localize('fileTools.rewriteDetail', "Same meaning, better words"), icon: Codicon.edit, how: `${edit}clearer words, same facts` },
				{ id: 'shorten', label: localize('fileTools.shorten', "Shorten"), icon: Codicon.fold, how: `${edit}fewer words, same facts` },
				{ id: 'expand', label: localize('fileTools.expand', "Expand"), icon: Codicon.unfold, how: `${edit}more detail, from the project and not made up` },
				{ id: 'check', label: localize('fileTools.check', "Check the Facts"), icon: Codicon.verified, how: `check each claim in this part against the project or its sources, fix what is wrong and say what you could not confirm` },
			],
		},
		{
			title: localize('fileTools.insert', "Insert"), tools: [
				{ id: 'table', label: localize('fileTools.table', "Table"), icon: Codicon.table, how: `${edit}a GitHub Markdown table` },
				{ id: 'diagram', label: localize('fileTools.diagram', "Diagram"), icon: Codicon.typeHierarchy, how: `${edit}a mermaid code block; the preview draws it` },
				{ id: 'tasks', label: localize('fileTools.taskList', "Task List"), icon: Codicon.checklist, how: `${edit}"- [ ]" items` },
				{ id: 'code', label: localize('fileTools.codeExample', "Code Example"), icon: Codicon.code, how: `${edit}a fenced code block with its language, taken from the project and working` },
			],
		},
	];
}

function videoTools(): IFileToolGroup[] {
	const apply = 'studio_apply ';
	return [
		{
			title: localize('fileTools.cut', "Cut"), tools: [
				{ id: 'trim', label: localize('fileTools.trim', "Trim"), icon: Codicon.arrowBoth, how: `${apply}ripple_trim {id, start?, end?} closes the gap; trim_clip leaves it` },
				{ id: 'split', label: localize('fileTools.split', "Split"), icon: Codicon.splitHorizontal, how: `${apply}split_clip {id, at}` },
				{ id: 'silence', label: localize('fileTools.silence', "Remove Silences"), icon: Codicon.mute, how: `studio_analyze gives the silences; one ${apply}with a remove_range each, last first, leaving 0.1 s of air` },
				{ id: 'speed', label: localize('fileTools.speed', "Speed"), icon: Codicon.dashboard, how: `${apply}set_clip {id, speed}` },
			],
		},
		{
			title: localize('fileTools.look', "Look"), tools: [
				{ id: 'title', label: localize('fileTools.titleText', "Title"), icon: Codicon.symbolKey, how: `${apply}add_clip {track: a text track, text, start, duration}, then set_text and set_transform` },
				{ id: 'transition', label: localize('fileTools.transition', "Transition"), icon: Codicon.arrowSwap, how: `${apply}set_transition {id, edge: "in"|"out", transition: "dissolve", duration: 0.5}` },
				{ id: 'color', label: localize('fileTools.color', "Color"), detail: localize('fileTools.colorDetail', "Exposure, curves, LUT"), icon: Codicon.symbolColor, how: `${apply}add_effect {clip, effect: "exposure"|"temperature"|"curve"|"wheels"|"lut", params}; check with studio_render frame` },
				{ id: 'motion', label: localize('fileTools.motion', "Motion"), detail: localize('fileTools.motionDetail', "Zoom, pan, rotate over time"), icon: Codicon.move, how: `${apply}set_keyframes {id, prop: "scale", keys: [{t:0,value:1},{t:4,value:1.15}]}` },
				{ id: 'crop', label: localize('fileTools.crop', "Crop or Reframe"), icon: Codicon.screenNormal, how: `${apply}set_transform {id, crop: {x,y,w,h}, scale, x, y}; the whole project: set_project {width, height}` },
			],
		},
		{
			title: localize('fileTools.sound', "Sound"), tools: [
				{ id: 'volume', label: localize('fileTools.volume', "Volume and Fades"), icon: Codicon.unmute, how: `${apply}set_clip {id, volume, audioFadeIn, audioFadeOut}` },
				{ id: 'voice', label: localize('fileTools.voice', "Clean Up Voice"), icon: Codicon.mic, how: `${apply}add_effect highpass {freq:80}, compressor {threshold:-18, ratio:3}, eq; denoise only if there is noise; then studio_analyze` },
				{ id: 'duck', label: localize('fileTools.duck', "Lower Music Under Voice"), icon: Codicon.settings, how: `${apply}set_keyframes volume on the music clip: down to 0.2 over 0.3 s where the voice starts, back up after it` },
				{ id: 'loudness', label: localize('fileTools.loudness', "Set Loudness"), icon: Codicon.pulse, how: `${apply}set_master {loudness: -14, limiter: true}` },
			],
		},
	];
}

/** What agents can do to a file of `kind`, by group. */
export function fileTools(kind: FileToolKind): readonly IFileToolGroup[] {
	switch (kind) {
		case 'sheet': return sheetTools();
		case 'slides': return slidesTools();
		case 'doc': return documentTools();
		case 'pdf': return pdfTools();
		case 'markdown': return markdownTools();
		case 'video': return videoTools();
	}
}

/** The block a picked tool becomes in the prompt. */
export function fileToolBlock(label: string, how: string): string {
	return `<tool_for_this name="${label}">${how}</tool_for_this>`;
}
