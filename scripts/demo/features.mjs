// Every function of the plugin and the check that proves it works.
//
// tests/feature-coverage.test.ts reads the source code and fails when a command, a menu entry, a
// button, a dialog, a setting, a text function, a shortcut or a file event is in no feature here,
// or when a check named here does not exist. A new function therefore needs a check before it
// can be merged.
//
// sources: what the coverage test finds in src/ (command:<id>, menu:<i18n key>, button:<i18n key>,
//          modal:<class>, setting:<i18n key>, text:<i18n key>, key:<shortcut>, event:<name>)
// checks:  fc:<step in function-check.mjs>  ui:<function in ui-check.mjs>
//          unit:<tests/file.test.ts>        hardware:<why only a real device can show it>

export const FEATURES = [
	// ---------------------------------------------------------------- drawing
	{ id: 'tools', sources: [], checks: ['fc:every tool button selects its tool', 'ui:checkToolbar'] },
	{ id: 'pen', sources: [], checks: ['fc:pen draws with the chosen colour and width', 'unit:tests/stroke-renderer.test.ts'] },
	{ id: 'colours', sources: ['button:toolbar_colors_more', 'button:toolbar_colors_back'], checks: ['fc:pen draws with the chosen colour and width', 'fc:colour row pages through more colours'] },
	{ id: 'custom colour', sources: ['button:toolbar_add_color', 'modal:ColorPickerModal'], checks: ['fc:add a colour with the colour picker and remove it'] },
	{ id: 'stroke widths', sources: ['button:settings_default_width'], checks: ['fc:pen draws with the chosen colour and width'] },
	{ id: 'line styles', sources: ['button:dash_solid', 'button:dash_dashed', 'button:dash_dotted'], checks: ['fc:line style from the pen menu is used'] },
	{ id: 'smoothing', sources: ['setting:settings_smoothing'], checks: ['fc:smoothing from the pen menu is stored'] },
	{ id: 'pressure', sources: ['setting:settings_pressure'], checks: ['fc:settings change what they say', 'hardware:pressure needs a real stylus'] },
	{ id: 'highlighter', sources: [], checks: ['fc:highlighter draws a highlighter stroke'] },
	{ id: 'hold to straighten', sources: ['setting:settings_shape_recognition', 'setting:settings_shape_hold_duration'], checks: ['fc:holding the pen straightens a line', 'fc:holding the pen works again on the next line', 'unit:tests/shape-recognizer.test.ts'] },
	{ id: 'shape tool', sources: [], checks: ['fc:shape tool turns a drawn box into a rectangle'] },
	{ id: 'angle snapping', sources: ['button:angle_snap', 'button:angle_options', 'button:angle_range'], checks: ['fc:the magnet button switches snapping on and off', 'fc:the angle menu sets step, range and display', 'unit:tests/angle-snap.test.ts'] },
	{ id: 'line handles', sources: ['button:shape_move_tip'], checks: ['fc:a line moves, bends and stretches by its handles', 'unit:tests/tool-shape.test.ts'] },
	{ id: 'shape bar', sources: ['button:shape_bar_fill_tip', 'button:shape_bar_dash_tip', 'button:shape_bar_lock_tip', 'button:shape_bar_edit_tip', 'button:shape_delete', 'button:shape_locked_badge', 'menu:shape_edit', 'menu:shape_delete', 'modal:ShapeOptionsModal'], checks: ['fc:shape bar fills, dashes, locks, edits and deletes a shape'] },
	{ id: 'eraser', sources: ['button:popover_eraser_size', 'command:toggle-eraser-mode'], checks: ['fc:eraser (whole strokes) removes a stroke', 'fc:precision eraser cuts a gap into a stroke', 'fc:eraser size and mode command', 'unit:tests/eraser.test.ts'] },
	{ id: 'clear page', sources: ['button:popover_clear_page_desc', 'command:clear-active-page'], checks: ['fc:clear page empties the page, undo brings it back'] },
	{ id: 'undo redo', sources: ['button:toolbar_undo', 'button:toolbar_redo', 'key:z', 'key:y'], checks: ['fc:undo brings the erased stroke back, redo erases it again', 'fc:keyboard undo and redo', 'unit:tests/undo-page-edit.test.ts'] },

	// ---------------------------------------------------------------- lasso
	{ id: 'lasso', sources: ['button:lasso_duplicate', 'button:lasso_delete', 'menu:lasso_duplicate', 'menu:lasso_delete'], checks: ['fc:lasso selects, duplicates and deletes', 'ui:checkLassoBar', 'unit:tests/regression-lasso.test.ts'] },
	{ id: 'lasso copy paste', sources: ['button:lasso_copy', 'button:lasso_paste', 'menu:lasso_copy'], checks: ['fc:lasso copies and pastes'] },
	{ id: 'excerpts', sources: ['button:lasso_embed_note', 'button:clip_copy_link', 'button:clip_rename', 'button:clip_remove'], checks: ['fc:an excerpt from the lasso shows in a note', 'fc:an excerpt frame moves, resizes, renames and goes', 'fc:a finger moves an excerpt frame without scrolling', 'fc:the lasso menu hides the excerpt frames', 'ui:checkClipFrame', 'unit:tests/clip-layer.test.ts', 'unit:tests/page-embed-clip.test.ts'] },
	{ id: 'study tape', sources: ['button:tape_color', 'button:tape_clear_ink', 'button:tape_delete', 'button:tape_width'], checks: ['fc:study tape covers, a tap uncovers and covers again', 'fc:study tape: writing goes on the strip, the eraser takes only what one sees', 'fc:study tape: colours and widths of its own', 'fc:study tape: right click and a finger held open its bar', 'fc:study tape: a finger uncovers, also with stylus only', 'fc:study tape: button above the page uncovers and covers all', 'fc:study tape: the lasso moves, recolours and deletes a strip', 'fc:study tape covers a picture instead of moving it', 'fc:study tape stays out of notes', 'fc:study tape in the export only with the switch', 'ui:checkTape', 'unit:tests/page-tapes.test.ts', 'unit:tests/tape-tap.test.ts'] },
	{ id: 'lasso colour', sources: ['button:lasso_change_color'], checks: ['fc:lasso recolours the selection'] },
	{ id: 'lasso select all', sources: ['button:lasso_select_all'], checks: ['fc:lasso selects everything'] },
	{ id: 'rotate', sources: ['button:rotate_tip'], checks: ['fc:lasso rotates the selection', 'unit:tests/rotation.test.ts'] },

	// ---------------------------------------------------------------- text
	{ id: 'text box', sources: ['text:text_placeholder', 'text:text_move', 'text:text_width', 'text:text_delete', 'button:text_move', 'button:text_width'], checks: ['fc:text tool writes a text box', 'fc:text box moves, resizes and deletes'] },
	{ id: 'text formatting', sources: ['key:b', 'key:i', 'key:u', 'text:text_paragraph', 'text:text_align'], checks: ['fc:text formatting: bold, italic, underline, heading, alignment', 'unit:tests/text-markdown.test.ts'] },
	{ id: 'text size and font', sources: ['text:text_size', 'text:text_size_list', 'text:text_font', 'text:text_font_default', 'button:text_font'], checks: ['fc:text size and font', 'ui:checkTextMenus', 'unit:tests/text-size-combo.test.ts'] },
	{ id: 'text colour', sources: ['text:text_color', 'text:text_color_default', 'text:text_color_more', 'button:text_color_more', 'text:text_highlight', 'text:text_highlight_none'], checks: ['fc:text colour and highlight'] },
	{ id: 'text design', sources: ['text:text_design', 'text:text_presets', 'text:text_border', 'text:text_border_width', 'text:text_background', 'text:text_opacity', 'text:text_corner', 'text:text_padding', 'text:text_none', 'text:text_callout_title', 'text:text_callout_type', 'button:text_callout_title', 'button:text_callout_type', 'button:text_opacity'], checks: ['fc:text design: preset, border, background, callout', 'unit:tests/text-callout.test.ts'] },
	{ id: 'text layers and lock', sources: ['text:text_front', 'text:text_behind', 'text:text_lock', 'text:text_unlock'], checks: ['fc:text box in front, behind, locked'] },

	// ---------------------------------------------------------------- images
	{ id: 'insert image', sources: ['button:toolbar_insert_image_menu', 'button:toolbar_insert_image_device', 'menu:img_source_vault', 'menu:img_source_device', 'menu:img_source_clipboard', 'modal:VaultImageModal'], checks: ['fc:insert an image from the vault', 'unit:tests/image-files.test.ts'] },
	{ id: 'paste and drop', sources: ['event:paste', 'event:drop'], checks: ['fc:pasting an image from the clipboard inserts it'] },
	{ id: 'text clipboard', sources: ['event:copy', 'event:cut'], checks: ['fc:text copy, cut and paste inside a text box', 'unit:tests/text-editor.test.ts'] },
	{ id: 'image edit', sources: ['button:img_resize', 'button:img_locked_badge', 'menu:img_crop', 'menu:img_delete', 'modal:ImageCropModal'], checks: ['fc:image resizes, locks, crops and deletes', 'unit:tests/image-layers.test.ts'] },
	{ id: 'images as files', sources: ['setting:settings_images_as_files'], checks: ['fc:insert an image from the vault', 'unit:tests/image-files.test.ts'] },

	// ---------------------------------------------------------------- radial menu and input
	{ id: 'radial menu', sources: ['button:radial_open', 'command:open-radial-menu', 'setting:settings_radial_info'], checks: ['fc:right click opens the radial menu, picking a tool there selects it', 'fc:radial menu command'] },
	{ id: 'long press', sources: ['setting:settings_radial_long_press'], checks: ['fc:a finger long press opens the radial menu every time', 'ui:checkLongPress', 'unit:tests/touch-ends.test.ts'] },
	{ id: 'right mouse button', sources: ['setting:settings_mouse_right'], checks: ['fc:right mouse button can hold the eraser', 'unit:tests/mouse-right-click.test.ts'] },
	{ id: 'pen buttons', sources: ['setting:settings_pen_barrel', 'setting:settings_pen_eraser', 'setting:settings_pen_detect'], checks: ['fc:settings change what they say', 'hardware:barrel and eraser buttons need a real pen'] },
	{ id: 'palm rejection', sources: ['setting:settings_stylus_only', 'command:toggle-stylus-only-mode'], checks: ['fc:stylus-only mode: a finger scrolls instead of drawing', 'unit:tests/palm-rejection.test.ts'] },
	{ id: 'pen diagnostics', sources: ['command:toggle-pen-diagnostics'], checks: ['fc:pen diagnostics command shows and hides the overlay'] },

	// ---------------------------------------------------------------- pages
	{ id: 'pages', sources: ['button:sidebar_new_page', 'command:add-new-page', 'button:sidebar_duplicate_page', 'menu:sidebar_duplicate_page', 'button:sidebar_delete_page'], checks: ['fc:pages: add, duplicate, delete', 'fc:sidebar page menu: duplicate and delete'] },
	{ id: 'page navigation', sources: ['button:toolbar_prev_page', 'button:toolbar_next_page', 'button:sidebar_page'], checks: ['fc:previous and next page, sidebar jumps to a page'] },
	{ id: 'page format', sources: ['button:toolbar_page_settings', 'button:sidebar_change_format_bg', 'menu:sidebar_change_format_bg', 'modal:PageSettingsModal'], checks: ['fc:page settings change format and background'] },
	{ id: 'default page', sources: ['setting:settings_default_format', 'setting:settings_default_orientation', 'setting:settings_default_background', 'setting:settings_default_width', 'setting:settings_default_color', 'modal:DefaultPageSettingsModal'], checks: ['fc:new pages use the default page settings'] },
	{ id: 'topics', sources: ['menu:sidebar_remove_group', 'button:sidebar_clear_filter', 'button:sidebar_assign_topic'], checks: ['fc:sidebar topics and search filter'] },
	{ id: 'thumbnails', sources: ['setting:settings_page_thumbnails'], checks: ['fc:settings change what they say'] },
	{ id: 'sidebar', sources: ['button:toolbar_toggle_sidebar'], checks: ['fc:sidebar opens and closes'] },

	// ---------------------------------------------------------------- view
	{ id: 'zoom', sources: ['button:toolbar_zoom_in', 'button:toolbar_zoom_out', 'setting:settings_zoom_adaptive', 'setting:settings_render_quality'], checks: ['fc:zoom in and out', 'fc:settings change what they say'] },
	{ id: 'toolbar', sources: ['button:toolbar_hide', 'button:toolbar_show', 'command:toggle-toolbar'], checks: ['fc:toolbar hides and shows again', 'ui:checkToolbar'] },
	{ id: 'close buttons', sources: ['button:btn_close'], checks: ['fc:tool menu closes with its close button'] },

	// ---------------------------------------------------------------- notebooks and files
	{ id: 'save', sources: ['button:toolbar_save_now', 'button:notice_saved'], checks: ['fc:save writes everything to the file, reopening shows it again', 'ui:checkToolbar'] },
	{ id: 'notebooks', sources: ['command:create-new-notebook', 'command:open-notebook-file', 'command:open-drawing-view', 'button:menu_manage_notebooks', 'button:command_create_new_notebook', 'modal:PromptModal', 'modal:ConfirmModal', 'modal:NotebookPickerModal'], checks: ['fc:notebooks: create, rename and switch'] },
	{ id: 'folders', sources: ['button:folder_select_tip', 'setting:settings_notebooks_folder'], checks: ['fc:folders: switch subject', 'unit:tests/notebook-folders.test.ts'] },
	{ id: 'file events', sources: ['event:rename', 'event:delete', 'event:modify', 'event:file-open', 'event:css-change'], checks: ['fc:renaming the notebook file keeps the view working', 'unit:tests/pdf-references.test.ts'] },
	{ id: 'export', sources: ['command:export-notebook', 'modal:ExportModal'], checks: ['fc:export writes a file', 'unit:tests/export.test.ts'] },
	{ id: 'pdf', sources: ['command:import-pdf', 'menu:pdf_import_annotate', 'event:file-menu', 'modal:PdfImportModal', 'modal:VaultPdfSuggest'], checks: ['fc:pdf import adds its pages', 'unit:tests/pdf-import.test.ts'] },
	{ id: 'page embeds', sources: ['button:embed_copy_link', 'menu:embed_copy_link'], checks: ['fc:a page embedded in a note renders', 'unit:tests/page-embed-ref.test.ts'] },
	{ id: 'language', sources: ['setting:settings_language'], checks: ['fc:settings change what they say', 'unit:tests/i18n.test.ts'] },
	{ id: 'benchmark', sources: ['command:run-performance-benchmark'], checks: ['unit:tests/regression-misc.test.ts'] },
];
