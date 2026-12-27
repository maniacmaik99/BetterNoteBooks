import { App, ButtonComponent, Notice, PluginSettingTab, Setting } from 'obsidian';
import type BetterNotebookPlugin from './main';
import { DEFAULT_SETTINGS, PageFormat, PageOrientation, PagePattern, RenderQuality, PenButtonAction } from './types';
import { patternOptions } from './ui/page-patterns';
import { SUPPORTED_LANGUAGES, setLanguage, t } from './i18n';
import { createPenButtonDetector, DetectedPenButton } from './ui/pen-button-detector';

export class BetterNotebookSettingTab extends PluginSettingTab {
	private plugin: BetterNotebookPlugin;

	constructor(app: App, plugin: BetterNotebookPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	getSettingDefinitions(): unknown[] {
		return [];
	}

	public display(): void {
		const { containerEl } = this;
		containerEl.empty();

		new Setting(containerEl)
			.setName(t('settings_language'))
			.setDesc(t('settings_language_desc'))
			.addDropdown((dropdown) => {
				SUPPORTED_LANGUAGES.forEach((lang) => {
					dropdown.addOption(lang.code, lang.nativeName);
				});
				dropdown.setValue(this.plugin.settings.language || 'auto');
				dropdown.onChange(async (val) => {
					this.plugin.settings.language = val;
					setLanguage(val);
					await this.plugin.saveSettings();
					this.plugin.notifyLanguageChanged();
					this.display();
				});
			});

		new Setting(containerEl)
			.setName(t('settings_smoothing'))
			.setDesc(t('settings_smoothing_desc'))
			.addSlider((slider) =>
				slider
					.setLimits(0.1, 0.9, 0.05)
					.setValue(this.plugin.settings.smoothingFactor)
					.setDynamicTooltip()
					.onChange(async (val) => {
						this.plugin.settings.smoothingFactor = val;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName(t('settings_pressure'))
			.setDesc(t('settings_pressure_desc'))
			.addSlider((slider) =>
				slider
					.setLimits(0.5, 4.0, 0.1)
					.setValue(this.plugin.settings.pressureSensitivity)
					.setDynamicTooltip()
					.onChange(async (val) => {
						this.plugin.settings.pressureSensitivity = val;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName(t('settings_render_quality'))
			.setDesc(t('settings_render_quality_desc'))
			.addDropdown((dropdown) =>
				dropdown
					.addOption('performance', t('render_quality_performance'))
					.addOption('balanced', t('render_quality_balanced'))
					.addOption('quality', t('render_quality_quality'))
					.setValue(this.plugin.settings.renderQuality ?? 'balanced')
					.onChange(async (val) => {
						this.plugin.settings.renderQuality = val as RenderQuality;
						await this.plugin.saveSettings();
						this.plugin.refreshAllViews();
					}),
			);

		new Setting(containerEl)
			.setName(t('settings_default_format'))
			.setDesc(t('settings_default_format_desc'))
			.addDropdown((dropdown) =>
				dropdown
					.addOption('a4', t('format_a4'))
					.addOption('a5', t('format_a5'))
					.addOption('a3', t('format_a3'))
					.addOption('letter', t('format_letter'))
					.setValue(this.plugin.settings.defaultPageFormat)
					.onChange(async (val) => {
						this.plugin.settings.defaultPageFormat = val as PageFormat;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName(t('settings_default_orientation'))
			.setDesc(t('settings_default_orientation_desc'))
			.addDropdown((dropdown) =>
				dropdown
					.addOption('portrait', t('orientation_portrait'))
					.addOption('landscape', t('orientation_landscape'))
					.setValue(this.plugin.settings.defaultOrientation)
					.onChange(async (val) => {
						this.plugin.settings.defaultOrientation =
							val as PageOrientation;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName(t('settings_default_background'))
			.setDesc(t('settings_default_background_desc'))
			.addDropdown((dropdown) =>
				dropdown
					.addOptions(patternOptions())
					.setValue(this.plugin.settings.defaultBackground)
					.onChange(async (val) => {
						this.plugin.settings.defaultBackground =
							val as PagePattern;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName(t('settings_default_width'))
			.setDesc(t('settings_default_width_desc'))
			.addSlider((slider) =>
				slider
					.setLimits(1, 10, 0.5)
					.setValue(this.plugin.settings.defaultWidth)
					.setDynamicTooltip()
					.onChange(async (val) => {
						this.plugin.settings.defaultWidth = val;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName(t('settings_default_color'))
			.setDesc(t('settings_default_color_desc'))
			.addColorPicker((color) =>
				color
					.setValue(this.plugin.settings.defaultColor)
					.onChange(async (val) => {
						this.plugin.settings.defaultColor = val;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName(t('settings_shape_recognition'))
			.setDesc(t('settings_shape_recognition_desc'))
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.shapeRecognitionEnabled)
					.onChange(async (val) => {
						this.plugin.settings.shapeRecognitionEnabled = val;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName(t('settings_shape_hold_duration'))
			.setDesc(t('settings_shape_hold_duration_desc'))
			.addSlider((slider) =>
				slider
					.setLimits(250, 800, 50)
					.setValue(this.plugin.settings.shapeHoldDurationMs)
					.setDynamicTooltip()
					.onChange(async (val) => {
						this.plugin.settings.shapeHoldDurationMs = val;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName(t('settings_stylus_only'))
			.setDesc(t('settings_stylus_only_desc'))
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.stylusOnlyMode)
					.onChange(async (val) => {
						this.plugin.settings.stylusOnlyMode = val;
						await this.plugin.saveSettings();
						this.plugin.applyLiveSettings();
					}),
			);

		// Pen buttons & radial menu
		const penActionDropdown = (
			setting: Setting,
			key: 'penBarrelAction' | 'penEraserAction' | 'mouseRightAction',
		): Setting =>
			setting.addDropdown((dropdown) =>
				dropdown
					.addOption('radial', t('pen_action_radial'))
					.addOption('eraser', t('pen_action_eraser'))
					.addOption('highlighter', t('pen_action_highlighter'))
					.addOption('lasso', t('pen_action_lasso'))
					.addOption('none', t('pen_action_none'))
					.setValue(this.plugin.settings[key])
					.onChange(async (val) => {
						this.plugin.settings[key] = val as PenButtonAction;
						await this.plugin.saveSettings();
					}),
			);

		penActionDropdown(
			new Setting(containerEl).setName(t('settings_pen_barrel')).setDesc(t('settings_pen_barrel_desc')),
			'penBarrelAction',
		);
		penActionDropdown(
			new Setting(containerEl).setName(t('settings_pen_eraser')).setDesc(t('settings_pen_eraser_desc')),
			'penEraserAction',
		);
		penActionDropdown(
			new Setting(containerEl).setName(t('settings_mouse_right')).setDesc(t('settings_mouse_right_desc')),
			'mouseRightAction',
		);

		// Detect how this pen's buttons arrive, then map one with a single click
		const detectSetting = new Setting(containerEl)
			.setName(t('settings_pen_detect'))
			.setDesc(t('settings_pen_detect_desc'));
		let detected: DetectedPenButton | null = null;
		const assignButtons: ButtonComponent[] = [];
		const assignBtn = (action: PenButtonAction, label: string) =>
			detectSetting.addButton((btn) => {
				assignButtons.push(btn);
				btn.setButtonText(label).setDisabled(true);
				btn.onClick(async () => {
					if (!detected || detected === 'tip') return;
					const key = detected === 'eraser' ? 'penEraserAction' : 'penBarrelAction';
					this.plugin.settings[key] = action;
					await this.plugin.saveSettings();
					new Notice(t('pen_detect_saved'));
					this.display();
				});
			});
		assignBtn('radial', t('pen_detect_assign_radial'));
		assignBtn('eraser', t('pen_detect_assign_eraser'));
		const detectorPad = createPenButtonDetector(containerEl, (button) => {
			detected = button;
			// Obsidian's ButtonComponent tracks its own disabled state
			for (const btn of assignButtons) btn.setDisabled(button === 'tip');
		});
		// Keep the test pad directly below its setting
		detectSetting.settingEl.insertAdjacentElement('afterend', detectorPad);

		new Setting(containerEl)
			.setName(t('settings_page_thumbnails'))
			.setDesc(t('settings_page_thumbnails_desc'))
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.showPageThumbnails).onChange(async (val) => {
					this.plugin.settings.showPageThumbnails = val;
					await this.plugin.saveSettings();
					this.plugin.refreshAllViews();
				}),
			);

		new Setting(containerEl)
			.setName(t('settings_images_as_files'))
			.setDesc(t('settings_images_as_files_desc'))
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.storeImagesAsFiles).onChange(async (val) => {
					this.plugin.settings.storeImagesAsFiles = val;
					await this.plugin.saveSettings();
				}),
			);

		// How to open the radial menu at all (on iPad the Apple Pencil's own gestures never reach plugins)
		new Setting(containerEl).setName(t('settings_radial_info')).setDesc(t('settings_radial_info_desc'));

		new Setting(containerEl)
			.setName(t('settings_radial_long_press'))
			.setDesc(t('settings_radial_long_press_desc'))
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.radialLongPress).onChange(async (val) => {
					this.plugin.settings.radialLongPress = val;
					await this.plugin.saveSettings();
				}),
			);

		new Setting(containerEl)
			.setName(t('settings_zoom_adaptive'))
			.setDesc(t('settings_zoom_adaptive_desc'))
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.zoomAdaptiveStrokeWidth)
					.onChange(async (val) => {
						this.plugin.settings.zoomAdaptiveStrokeWidth = val;
						await this.plugin.saveSettings();
						this.plugin.applyLiveSettings();
					}),
			);

		new Setting(containerEl)
			.setName(t('settings_notebooks_folder'))
			.setDesc(t('settings_notebooks_folder_desc'))
			.addText((text) =>
				text
					.setPlaceholder(DEFAULT_SETTINGS.notebooksFolder)
					.setValue(this.plugin.settings.notebooksFolder || DEFAULT_SETTINGS.notebooksFolder)
					.onChange(async (val) => {
						this.plugin.settings.notebooksFolder = val.trim() || DEFAULT_SETTINGS.notebooksFolder;
						await this.plugin.saveSettings();
					}),
			);
	}
}
