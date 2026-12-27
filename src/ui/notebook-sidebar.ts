import { App, Menu, setIcon } from 'obsidian';
import { NotebookEngine, getPageDisplayName } from '../engine/notebook-engine';
import { NotebookPage } from '../types';
import { PromptModal } from './prompt-modal';
import { t } from '../i18n';
import { PageThumbnails } from '../engine/page-thumbnail';

export interface NotebookSidebarCallbacks {
	onSelectPage: (pageId: string) => void;
	onAddPage: () => void;
	onDeletePage: (pageId: string) => void;
	onDuplicatePage: (pageId: string) => void;
	onGroupChanged: (pageId: string, newGroup: string) => void;
	onFormatChangeRequested: (pageId: string) => void;
	onCopyEmbedLink: (pageId: string) => void;
	onExportPage: (pageId: string) => void;
}

export class NotebookSidebar {
	private app: App;
	private containerEl: HTMLElement;
	private engine: NotebookEngine;
	private callbacks: NotebookSidebarCallbacks;

	private searchQuery = '';
	/** null = all pages. */
	private activeGroupFilter: string | null = null;
	private activePageId: string | null = null;

	private listContainerEl!: HTMLElement;
	private searchInputEl!: HTMLInputElement;
	private groupSuggestionsEl!: HTMLElement;
	private activeFilterBadgeEl!: HTMLElement;
	private thumbnails: PageThumbnails;
	private showThumbnails = true;

	constructor(
		app: App,
		parentEl: HTMLElement,
		engine: NotebookEngine,
		callbacks: NotebookSidebarCallbacks,
	) {
		this.app = app;
		this.engine = engine;
		this.callbacks = callbacks;
		this.thumbnails = new PageThumbnails((id) => this.engine.getPage(id), app);

		this.containerEl = parentEl.createDiv({
			cls: 'betternotebook-sidebar has-thumbnails',
		});

		this.renderHeader();
		this.renderSearchAndFilters();
		this.renderPageList();
	}

	public setEngine(engine: NotebookEngine): void {
		this.engine = engine;
		this.thumbnails.invalidateAll();
		this.refresh();
	}

	/** Redraws a page's thumbnail (lazily, when idle and visible). */
	public invalidatePage(pageId: string): void {
		this.thumbnails.invalidate(pageId);
	}

	public setShowThumbnails(show: boolean): void {
		if (this.showThumbnails === show) return;
		this.showThumbnails = show;
		this.containerEl.toggleClass('has-thumbnails', show);
		this.refresh();
	}

	public destroy(): void {
		this.thumbnails.destroy();
	}

	public setActivePageId(pageId: string | null): void {
		this.activePageId = pageId;
		const cards =
			this.listContainerEl?.querySelectorAll<HTMLElement>(
				'.betternotebook-page-card',
			);
		if (cards) {
			cards.forEach((card) => {
				const id = card.getAttribute('data-page-id');
				if (id === pageId) {
					card.classList.add('is-active');
				} else {
					card.classList.remove('is-active');
				}
			});
		}
	}

	public refresh(): void {
		// Page settings (format, background) may have changed: redraw lazily
		this.thumbnails.invalidateAll();
		this.renderActiveFilterBadge();
		this.renderPageListItems();
	}

	public refreshAll(): void {
		const typed = this.searchInputEl.value;
		this.containerEl.empty();
		this.renderHeader();
		this.renderSearchAndFilters();
		this.searchInputEl.value = typed;
		this.renderPageList();
	}

	private renderHeader(): void {
		const header = this.containerEl.createDiv({
			cls: 'betternotebook-sidebar-header',
		});

		const title = header.createSpan({
			cls: 'betternotebook-sidebar-title',
			text: t('sidebar_title'),
		});
		title.title = this.engine.getDocument().title;

		const addPageBtn = header.createEl('button', {
			cls: 'betternotebook-sidebar-icon-btn',
			title: t('sidebar_new_page'),
		});
		setIcon(addPageBtn, 'plus');
		addPageBtn.addEventListener('click', () => {
			this.callbacks.onAddPage();
		});
	}

	private renderSearchAndFilters(): void {
		const filterBox = this.containerEl.createDiv({
			cls: 'betternotebook-sidebar-filters',
		});

		// Active filter badge row (only shown when a group filter is active)
		this.activeFilterBadgeEl = filterBox.createDiv({
			cls: 'betternotebook-active-filter-row',
		});
		this.renderActiveFilterBadge();

		// Search input container with suggestions dropdown
		const searchContainer = filterBox.createDiv({
			cls: 'betternotebook-search-container',
		});

		this.searchInputEl = searchContainer.createEl('input', {
			cls: 'betternotebook-search-input',
			attr: {
				type: 'text',
				placeholder: t('sidebar_search_placeholder'),
			},
		});

		this.groupSuggestionsEl = searchContainer.createDiv({
			cls: 'betternotebook-group-suggestions-dropdown',
		});

		this.searchInputEl.addEventListener('focus', () => {
			this.renderGroupSuggestions();
			this.groupSuggestionsEl.addClass('is-open');
		});

		this.searchInputEl.addEventListener('click', () => {
			this.renderGroupSuggestions();
			this.groupSuggestionsEl.addClass('is-open');
		});

		this.searchInputEl.addEventListener('input', () => {
			this.searchQuery = this.searchInputEl.value.toLowerCase().trim();
			this.renderPageListItems();
			this.renderGroupSuggestions();
		});

		// Hide suggestions when clicking outside
		this.containerEl.addEventListener('click', (e) => {
			if (!searchContainer.contains(e.target as Node)) {
				this.groupSuggestionsEl.removeClass('is-open');
			}
		});
	}

	private renderActiveFilterBadge(): void {
		this.activeFilterBadgeEl.empty();
		if (this.activeGroupFilter !== null) {
			const badge = this.activeFilterBadgeEl.createDiv({
				cls: 'betternotebook-active-filter-badge',
			});
			badge.createSpan({
				text: `${t('sidebar_group_prefix')} ${this.activeGroupFilter}`,
			});
			const clearBtn = badge.createSpan({
				cls: 'betternotebook-clear-filter-btn',
				text: '✕',
				title: t('sidebar_clear_filter'),
			});
			clearBtn.addEventListener('click', (e) => {
				e.stopPropagation();
				this.activeGroupFilter = null;
				this.renderActiveFilterBadge();
				this.renderPageListItems();
			});
		}
	}

	private renderGroupSuggestions(): void {
		this.groupSuggestionsEl.empty();

		this.groupSuggestionsEl.createDiv({
			cls: 'betternotebook-suggestions-header',
			text: t('sidebar_select_topic'),
		});

		// All pages option
		const allPages = this.engine.getPages();
		const allItem = this.groupSuggestionsEl.createDiv({
			cls: `betternotebook-suggestion-item ${this.activeGroupFilter === null ? 'is-active' : ''}`,
		});
		allItem.createSpan({ text: t('sidebar_all_pages') });
		allItem.createSpan({
			cls: 'betternotebook-suggestion-count',
			text: `${allPages.length}`,
		});
		allItem.addEventListener('click', (e) => {
			e.stopPropagation();
			this.activeGroupFilter = null;
			this.searchInputEl.value = '';
			this.searchQuery = '';
			this.groupSuggestionsEl.removeClass('is-open');
			this.renderActiveFilterBadge();
			this.renderPageListItems();
		});

		// Existing groups
		const groups = this.engine.getGroups();
		for (const grp of groups) {
			const count = allPages.filter((p) => p.group === grp).length;
			const item = this.groupSuggestionsEl.createDiv({
				cls: `betternotebook-suggestion-item ${this.activeGroupFilter === grp ? 'is-active' : ''}`,
			});
			item.createSpan({ text: grp });
			item.createSpan({
				cls: 'betternotebook-suggestion-count',
				text: `${count}`,
			});
			item.addEventListener('click', (e) => {
				e.stopPropagation();
				this.activeGroupFilter = grp;
				this.searchInputEl.value = '';
				this.searchQuery = '';
				this.groupSuggestionsEl.removeClass('is-open');
				this.renderActiveFilterBadge();
				this.renderPageListItems();
			});
		}

		// Option to create a new group
		const newItem = this.groupSuggestionsEl.createDiv({
			cls: 'betternotebook-suggestion-item new-group-action',
		});
		newItem.createSpan({ text: `+ ${t('sidebar_add_group_title')}...` });
		newItem.addEventListener('click', (e) => {
			e.stopPropagation();
			this.groupSuggestionsEl.removeClass('is-open');
			new PromptModal(
				this.app,
				t('sidebar_add_group_title'),
				'',
				t('sidebar_group_placeholder'),
				(newGroup) => {
					this.engine.addGroup(newGroup);
					this.activeGroupFilter = newGroup;
					this.renderActiveFilterBadge();
					this.renderPageListItems();
				},
			).open();
		});
	}

	private renderPageList(): void {
		this.listContainerEl = this.containerEl.createDiv({
			cls: 'betternotebook-sidebar-page-list',
		});
		this.renderPageListItems();
	}

	private renderPageListItems(): void {
		this.listContainerEl.empty();

		let pages = this.engine.getPages();
		this.thumbnails.prune(new Set(pages.map((p) => p.id)));

		// Filter by group if user selected a group
		if (this.activeGroupFilter !== null) {
			pages = pages.filter((p) => p.group === this.activeGroupFilter);
		}

		// Filter by search query if typed
		if (this.searchQuery) {
			pages = pages.filter((p) => {
				// "Page 3" counts from its start only: "ag" would find every page
				const pageName = `${t('sidebar_page')} ${p.pageNumber}`;
				const name = getPageDisplayName(p);
				const titleMatch = name !== pageName && name.toLowerCase().includes(this.searchQuery);
				const groupMatch = p.group
					? p.group.toLowerCase().includes(this.searchQuery)
					: false;
				const pageNumMatch =
					pageName.toLowerCase().startsWith(this.searchQuery) ||
					`seite ${p.pageNumber}`.startsWith(this.searchQuery) ||
					`page ${p.pageNumber}`.startsWith(this.searchQuery);
				return titleMatch || groupMatch || pageNumMatch;
			});
		}

		if (pages.length === 0) {
			this.listContainerEl.createDiv({
				cls: 'betternotebook-empty-state',
				text: t('sidebar_empty_state'),
			});
			return;
		}

		for (const page of pages) {
			this.renderPageCard(page);
		}
	}

	private renderPageCard(page: NotebookPage): void {
		const isActive = this.activePageId === page.id;
		const card = this.listContainerEl.createDiv({
			cls: `betternotebook-page-card ${isActive ? 'is-active' : ''}`,
			attr: { 'data-page-id': page.id },
		});

		if (this.showThumbnails) {
			const frame = card.createDiv({ cls: 'betternotebook-page-thumb-frame' });
			frame.appendChild(this.thumbnails.get(page.id));
		}

		const info = card.createDiv({ cls: 'betternotebook-page-card-info' });

		const titleRow = info.createDiv({ cls: 'betternotebook-page-card-title' });
		const displayTitle = getPageDisplayName(page);
		titleRow.createSpan({
			text: `${page.pageNumber}. ${displayTitle}`,
		});

		const badgeRow = info.createDiv({ cls: 'betternotebook-page-card-badges' });
		badgeRow.createSpan({
			cls: 'betternotebook-badge format',
			text: (page.format || 'a4').toUpperCase(),
		});

		const openGroupMenu = (e: MouseEvent) => {
			e.stopPropagation();
			const menu = new Menu();
			const groups = this.engine.getGroups();

			for (const grp of groups) {
				menu.addItem((item) =>
					item
						.setTitle(grp)
						.setIcon(page.group === grp ? 'check' : 'tag')
						.onClick(() => {
							this.callbacks.onGroupChanged(page.id, grp);
							this.refresh();
						}),
				);
			}

			menu.addSeparator();

			menu.addItem((item) =>
				item
					.setTitle(`+ ${t('sidebar_add_group_title')}...`)
					.setIcon('plus')
					.onClick(() => {
						new PromptModal(
							this.app,
							t('sidebar_add_group_title'),
							'',
							t('sidebar_group_placeholder'),
							(newGroup) => {
								this.engine.addGroup(newGroup);
								this.callbacks.onGroupChanged(page.id, newGroup);
								this.refresh();
							},
						).open();
					}),
			);

			if (page.group) {
				menu.addItem((item) =>
					item
						.setTitle(t('sidebar_remove_group'))
						.setIcon('trash')
						.onClick(() => {
							this.callbacks.onGroupChanged(page.id, '');
							this.refresh();
						}),
				);
			}

			menu.showAtMouseEvent(e);
		};

		if (page.group) {
			const groupBadge = badgeRow.createSpan({
				cls: 'betternotebook-badge group',
				text: page.group,
			});
			groupBadge.title = t('sidebar_assign_topic');
			groupBadge.addEventListener('click', (e) => {
				openGroupMenu(e);
			});
		} else {
			const addGroupBadge = badgeRow.createSpan({
				cls: 'betternotebook-badge add-group',
				text: `+ ${t('sidebar_group_prefix').replace(':', '')}`,
			});
			addGroupBadge.title = t('sidebar_assign_topic');
			addGroupBadge.addEventListener('click', (e) => {
				openGroupMenu(e);
			});
		}

		// Quick actions on card
		const actions = card.createDiv({
			cls: 'betternotebook-page-card-actions',
		});

		const linkBtn = actions.createEl('button', {
			cls: 'betternotebook-card-btn',
			title: t('embed_copy_link'),
		});
		setIcon(linkBtn, 'link');
		linkBtn.addEventListener('click', (e) => {
			e.stopPropagation();
			this.callbacks.onCopyEmbedLink(page.id);
		});

		const dupBtn = actions.createEl('button', {
			cls: 'betternotebook-card-btn',
			title: t('sidebar_duplicate_page'),
		});
		setIcon(dupBtn, 'copy');
		dupBtn.addEventListener('click', (e) => {
			e.stopPropagation();
			this.callbacks.onDuplicatePage(page.id);
		});

		const formatBtn = actions.createEl('button', {
			cls: 'betternotebook-card-btn',
			title: t('sidebar_change_format_bg'),
		});
		setIcon(formatBtn, 'sliders');
		formatBtn.addEventListener('click', (e) => {
			e.stopPropagation();
			this.callbacks.onFormatChangeRequested(page.id);
		});

		const delBtn = actions.createEl('button', {
			cls: 'betternotebook-card-btn delete',
			title: t('sidebar_delete_page'),
		});
		setIcon(delBtn, 'trash-2');
		delBtn.addEventListener('click', (e) => {
			e.stopPropagation();
			const menu = new Menu();
			menu.addItem((item) =>
				item
					.setTitle(`${t('sidebar_delete_page')}: ${t('sidebar_page')} ${page.pageNumber}`)
					.setIcon('trash-2')
					.onClick(() => {
						this.callbacks.onDeletePage(page.id);
					}),
			);
			menu.showAtMouseEvent(e);
		});

		// Right click / long press: page menu
		card.addEventListener('contextmenu', (e) => {
			e.preventDefault();
			const menu = new Menu();
			menu.addItem((item) =>
				item.setTitle(t('embed_copy_link')).setIcon('link').onClick(() => this.callbacks.onCopyEmbedLink(page.id)),
			);
			menu.addItem((item) =>
				item.setTitle(t('sidebar_duplicate_page')).setIcon('copy').onClick(() => this.callbacks.onDuplicatePage(page.id)),
			);
			menu.addItem((item) =>
				item
					.setTitle(t('sidebar_change_format_bg'))
					.setIcon('sliders')
					.onClick(() => this.callbacks.onFormatChangeRequested(page.id)),
			);
			menu.addItem((item) =>
				item.setTitle(`${t('export_page')}…`).setIcon('download').onClick(() => this.callbacks.onExportPage(page.id)),
			);
			menu.showAtMouseEvent(e);
		});

		// Jump to page on click
		card.addEventListener('click', () => {
			this.callbacks.onSelectPage(page.id);
		});
	}
}
