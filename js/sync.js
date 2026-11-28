/**
 * Sync Module
 * Handles synchronization between a public Google Sheet (via CSV export) and local storage.
 */

const SyncService = {

  /**
   * Sync a deck with its source sheet.
   * @param {string} deckId
   * @returns {Promise<{success: boolean, message: string, stats?: Object}>}
   */
  async syncDeck(deckId) {
    const deck = DeckStorage.getById(deckId);

    if (!deck) {
      return { success: false, message: 'Paquet introuvable' };
    }

    if (!deck.csvUrl) {
      return { success: false, message: 'Ce paquet n\'est lié à aucune feuille' };
    }

    Alpine.store('app').setLoading(true);

    try {
      const result = await this.fetchDeckSource(deck);

      if (!result.success) {
        return { success: false, message: result.error };
      }

      const syncStats = await CardStorage.syncCards(deck.id, result.cards);

      DeckStorage.update(deck.id, {
        tabs: result.tabs,
        dimensions: result.dimensions,
        lastSyncedAt: new Date().toISOString()
      });

      Alpine.store('app').loadDecks();

      const message = `Synchronisé : ${syncStats.created} nouvelle(s), ${syncStats.updated} modifiée(s), ${syncStats.archived} archivée(s).`;

      return {
        success: true,
        message,
        stats: {
          totalCards: result.cards.length,
          ...syncStats
        }
      };

    } catch (error) {
      console.error('syncDeck error:', error);
      return { success: false, message: 'Échec de la synchronisation : ' + error.message };
    } finally {
      Alpine.store('app').setLoading(false);
    }
  },

  /**
   * Fetch all tabs of the deck's spreadsheet. Decks without a spreadsheetId
   * (shouldn't exist, but be safe) fall back to their single csvUrl.
   * @returns {Promise<{success:boolean, tabs?:Array, cards?:Array, dimensions?:string[], error?:string}>}
   */
  async fetchDeckSource(deck) {
    if (deck.spreadsheetId) {
      return SheetsService.fetchSpreadsheet(deck.spreadsheetId, deck.tabs);
    }
    const r = await SheetsService.fetchCsv(deck.csvUrl);
    if (!r.success) return r;
    const tabs = [{ gid: deck.gid || '0', name: deck.name }];
    const rows = r.cards.map(c => ({ ...c, facets: { 'Catégorie': [deck.name] } }));
    return { success: true, tabs, cards: Families.buildCards(rows), dimensions: ['Catégorie'] };
  },

  /**
   * Sync all decks that have a csvUrl. Runs on app load.
   * Failures per-deck are logged but do not abort the batch.
   */
  async syncAllDecks() {
    const decks = DeckStorage.getAll().filter(d => d.csvUrl);

    if (decks.length === 0) {
      return { success: true, results: [] };
    }

    const results = await Promise.all(
      decks.map(async deck => {
        const r = await this.syncDeck(deck.id);
        return { deckId: deck.id, deckName: deck.name, ...r };
      })
    );

    const allSuccess = results.every(r => r.success);
    return { success: allSuccess, results };
  },

  /**
   * Sync status for the deck list UI. Unchanged shape from the prior auth-based flow.
   */
  getSyncStatus(deckId) {
    const deck = DeckStorage.getById(deckId);

    if (!deck) {
      return { status: 'unknown', message: 'Paquet introuvable' };
    }

    if (!deck.csvUrl) {
      return { status: 'local', message: 'Paquet local (non synchronisé)' };
    }

    if (!deck.lastSyncedAt) {
      return { status: 'never', message: 'Jamais synchronisé' };
    }

    const lastSync = new Date(deck.lastSyncedAt);
    const now = new Date();
    const hoursSince = (now - lastSync) / (1000 * 60 * 60);

    if (hoursSince < 1) {
      return { status: 'fresh', message: 'Synchronisé à l\'instant' };
    } else if (hoursSince < 24) {
      return { status: 'ok', message: `Synchronisé il y a ${Math.floor(hoursSince)} h` };
    } else {
      const daysSince = Math.floor(hoursSince / 24);
      return { status: 'stale', message: `Synchronisé il y a ${daysSince} jour${daysSince > 1 ? 's' : ''}` };
    }
  },

  isOnline() {
    return navigator.onLine;
  }
};

window.SyncService = SyncService;

window.addEventListener('online', () => {
  console.log('De retour en ligne.');
  if (window.Alpine && Alpine.store('app')) {
    Alpine.store('app').showSuccess('De retour en ligne.');
  }
});

window.addEventListener('offline', () => {
  console.log('Gone offline');
  if (window.Alpine && Alpine.store('app')) {
    Alpine.store('app').showError('Hors ligne : tes cartes enregistrées restent disponibles.');
  }
});
