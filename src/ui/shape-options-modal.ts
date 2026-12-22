import { App, Modal, Setting } from 'obsidian';
import { Stroke, DashStyle } from '../types';
import { t } from '../i18n';

export class ShapeOptionsModal extends Modal {
	private stroke: Stroke;
	private onUpdate: () => void;
	private onDelete: () => void;

	constructor(
		app: App,
		stroke: Stroke,
		onUpdate: () => void,
		onDelete: () => void,
	) {
		super(app);
		this.stroke = stroke;
		this.onUpdate = onUpdate;
		this.onDelete = onDelete;
	}

	public onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('betternotebook-modal', 'betternotebook-shape-modal');

		const shape = this.stroke.shape;
		const shapeName = shape
			? shape.type === 'circle'
				? t('shape_name_circle')
				: shape.type === 'rectangle'
					? t('shape_name_rectangle')
					: shape.type === 'triangle'
						? t('shape_name_triangle')
						: shape.type === 'polygon'
							? t('shape_name_polygon')
							: t('shape_name_line')
			: t('shape_name_generic');

		contentEl.createEl('h2', {
			text: t('shape_opt_title').replace('{shape}', shapeName),
		});

		// 1. Linienstil (durchgezogen, gestrichelt, gepunktet)
		new Setting(contentEl)
			.setName(t('popover_line_style'))
			.setDesc(t('shape_opt_line_style_desc'))
			.addDropdown((dropdown) =>
				dropdown
					.addOption('solid', `${t('dash_solid')} (──────)`)
					.addOption('dashed', `${t('dash_dashed')} (- - - -)`)
					.addOption('dotted', `${t('dash_dotted')} (• • • •)`)
					.setValue(this.stroke.style.dashStyle || 'solid')
					.onChange((val) => {
						const dash = val as DashStyle;
						this.stroke.style.dashStyle = dash;
						if (this.stroke.shape) {
							this.stroke.shape.dashStyle = dash;
						}
						this.onUpdate();
					}),
			);

		// 2. Linienstärke
		new Setting(contentEl)
			.setName(t('shape_opt_line_width'))
			.setDesc(t('shape_opt_line_width_desc'))
			.addSlider((slider) =>
				slider
					.setLimits(1, 24, 1)
					.setValue(Math.round(this.stroke.style.width || 3))
					.setDynamicTooltip()
					.onChange((val) => {
						this.stroke.style.width = val;
						this.onUpdate();
					}),
			);

		// 3. Linienfarbe
		new Setting(contentEl)
			.setName(t('shape_opt_line_color'))
			.setDesc(t('shape_opt_line_color_desc'))
			.addColorPicker((cp) =>
				cp
					.setValue(this.stroke.style.color || '#242424')
					.onChange((color) => {
						this.stroke.style.color = color;
						this.onUpdate();
					}),
			);

		// 4. Linien-Deckkraft (Transparenz)
		new Setting(contentEl)
			.setName(t('shape_opt_line_opacity'))
			.setDesc(t('shape_opt_line_opacity_desc'))
			.addSlider((slider) =>
				slider
					.setLimits(10, 100, 5)
					.setValue(
						Math.round((this.stroke.style.opacity ?? 1.0) * 100),
					)
					.setDynamicTooltip()
					.onChange((val) => {
						const op = val / 100;
						this.stroke.style.opacity = op;
						if (this.stroke.shape) {
							this.stroke.shape.opacity = op;
						}
						this.onUpdate();
					}),
			);

		// 5. Füllung (nur für geschlossene Formen oder Form-Objekte)
		if (shape && shape.isClosed) {
			const fillSectionContainer = contentEl.createDiv({
				cls: 'betternotebook-shape-fill-section',
			});

			const renderFillControls = () => {
				fillSectionContainer.empty();

				new Setting(fillSectionContainer)
					.setName(t('shape_opt_fill'))
					.setDesc(t('shape_opt_fill_desc'))
					.addToggle((toggle) =>
						toggle
							.setValue(shape.hasFill ?? false)
							.onChange((val) => {
								shape.hasFill = val;
								if (val && !shape.fillColor) {
									shape.fillColor = this.stroke.style.color;
								}
								if (val && shape.fillOpacity === undefined) {
									shape.fillOpacity = 0.25;
								}
								this.onUpdate();
								renderFillControls();
							}),
					);

				if (shape.hasFill) {
					new Setting(fillSectionContainer)
						.setName(t('shape_opt_fill_color'))
						.setDesc(t('shape_opt_fill_color_desc'))
						.addColorPicker((cp) =>
							cp
								.setValue(
									shape.fillColor || this.stroke.style.color || '#242424',
								)
								.onChange((color) => {
									shape.fillColor = color;
									this.onUpdate();
								}),
						);

					new Setting(fillSectionContainer)
						.setName(t('shape_opt_fill_opacity'))
						.setDesc(t('shape_opt_fill_opacity_desc'))
						.addSlider((slider) =>
							slider
								.setLimits(5, 100, 5)
								.setValue(Math.round((shape.fillOpacity ?? 0.25) * 100))
								.setDynamicTooltip()
								.onChange((val) => {
									shape.fillOpacity = val / 100;
									this.onUpdate();
								}),
						);
				}
			};

			renderFillControls();
		}

		// 6. Position sperren (Fixieren)
		new Setting(contentEl)
			.setName(t('shape_opt_lock'))
			.setDesc(t('shape_opt_lock_desc'))
			.addToggle((toggle) =>
				toggle
					.setValue(this.stroke.isLocked ?? false)
					.onChange((val) => {
						this.stroke.isLocked = val;
						if (this.stroke.shape) {
							this.stroke.shape.isLocked = val;
						}
						this.onUpdate();
					}),
			);

		// 7. Form löschen (Danger Action)
		const actionContainer = contentEl.createDiv({
			cls: 'betternotebook-shape-modal-actions',
		});

		const deleteBtn = actionContainer.createEl('button', {
			cls: 'mod-warning',
			text: `🗑️ ${t('shape_delete')}`,
		});
		deleteBtn.addEventListener('click', () => {
			this.close();
			this.onDelete();
		});

		const doneBtn = actionContainer.createEl('button', {
			cls: 'mod-cta',
			text: t('btn_done'),
		});
		doneBtn.addEventListener('click', () => {
			this.close();
		});
	}

	public onClose(): void {
		const { contentEl } = this;
		contentEl.empty();
	}
}
