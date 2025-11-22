/**
 * 🎲 HOKM GAME ENGINE
 * موتور اصلی بازی حکم - پشتیبانی از ۲ تا ۵ نفر
 */

// ═══════════════════════════════════════════════════════════
// تنظیمات بازی
// ═══════════════════════════════════════════════════════════

const GAME_MODES = {
  '2P': { players: 2, cardsPerPlayer: 26, hasTeams: false, winScore: 13 },
  '3P': { players: 3, cardsPerPlayer: 17, hasTeams: false, winScore: 9 },
  '4P': { players: 4, cardsPerPlayer: 13, hasTeams: true, winScore: 7 },
  '5P': { players: 5, cardsPerPlayer: 10, hasTeams: false, winScore: 5 }
};

const SUITS = ['Hearts', 'Diamonds', 'Clubs', 'Spades'];
const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];

const RANK_VALUES = {
  '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '7': 7, '8': 8, '9': 9,
  '10': 10, 'J': 11, 'Q': 12, 'K': 13, 'A': 14
};

// ═══════════════════════════════════════════════════════════
// کلاس اصلی بازی
// ═══════════════════════════════════════════════════════════

class Game {
  constructor(roomId, gameMode) {
    this.roomId = roomId;
    this.gameMode = gameMode;
    this.config = GAME_MODES[gameMode];
    
    if (!this.config) {
      throw new Error('حالت بازی نامعتبر است!');
    }

    // بازیکنان
    this.players = new Map(); // playerId -> player object
    this.playerOrder = []; // ترتیب بازی
    
    // وضعیت بازی
    this.phase = 'waiting'; // waiting, choosing_hokm, playing, finished
    this.deck = [];
    this.hokm = null; // حکم انتخاب شده
    this.hakemId = null; // شناسه حاکم
    
    // وضعیت دست جاری
    this.tableCards = []; // کارت‌های روی میز
    this.currentTurn = 0; // اندیس بازیکن فعلی
    this.leadSuit = null; // خال اولین کارت دست
    
    // امتیازات
    this.scores = this.config.hasTeams 
      ? { teamA: 0, teamB: 0 }
      : new Map(); // playerId -> score
    
    // زمان
    this.createdAt = Date.now();
    this.lastActivity = Date.now();
    this.started = false;
  }

  // ─────────────────────────────────────────────────────────
  // مدیریت بازیکنان
  // ─────────────────────────────────────────────────────────

  addPlayer(playerId, name, socketId) {
    if (this.players.size >= this.config.players) {
      throw new Error('اتاق پر است!');
    }

    const team = this.config.hasTeams 
      ? (this.players.size % 2 === 0 ? 'A' : 'B')
      : null;

    this.players.set(playerId, {
      id: playerId,
      name,
      socketId,
      cards: [],
      team,
      isConnected: true,
      isHakem: false
    });

    this.playerOrder.push(playerId);

    if (!this.config.hasTeams) {
      this.scores.set(playerId, 0);
    }

    this.updateActivity();
  }

  reconnectPlayer(playerId, newSocketId) {
    const player = this.players.get(playerId);
    if (player) {
      player.socketId = newSocketId;
      player.isConnected = true;
      this.updateActivity();
    }
  }

  disconnectPlayer(playerId) {
    const player = this.players.get(playerId);
    if (player) {
      player.isConnected = false;
    }
  }

  hasPlayer(playerId) {
    return this.players.has(playerId);
  }

  isFull() {
    return this.players.size === this.config.players;
  }

  isStarted() {
    return this.started;
  }

  isPlayerConnected(playerId) {
    const player = this.players.get(playerId);
    return player && player.isConnected;
  }

  getPlayerCount() {
    return this.players.size;
  }

  getPlayerName(playerId) {
    const player = this.players.get(playerId);
    return player ? player.name : 'Unknown';
  }

  getPlayersList() {
    return Array.from(this.players.values()).map(p => ({
      id: p.id,
      name: p.name,
      team: p.team,
      isHakem: p.isHakem,
      cardCount: p.cards.length,
      isConnected: p.isConnected
    }));
  }

  getCurrentTurnName() {
    const playerId = this.playerOrder[this.currentTurn];
    return this.getPlayerName(playerId);
  }

  getHakemName() {
    return this.getPlayerName(this.hakemId);
  }

  // ─────────────────────────────────────────────────────────
  // مدیریت کارت‌ها
  // ─────────────────────────────────────────────────────────

  createDeck() {
    const deck = [];
    for (const suit of SUITS) {
      for (const rank of RANKS) {
        deck.push({ suit, rank });
      }
    }
    return deck;
  }

  shuffleDeck() {
    const deck = this.createDeck();
    // Fisher-Yates shuffle
    for (let i = deck.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [deck[i], deck[j]] = [deck[j], deck[i]];
    }
    return deck;
  }

  dealInitialCards() {
    this.deck = this.shuffleDeck();
    
    // پخش کارت‌ها یکی یکی تا پیدا کردن حاکم
    let hakemFound = false;
    let cardIndex = 0;

    while (!hakemFound && cardIndex < this.deck.length) {
      for (let i = 0; i < this.playerOrder.length && !hakemFound; i++) {
        const playerId = this.playerOrder[i];
        const player = this.players.get(playerId);
        const card = this.deck[cardIndex++];
        
        player.cards.push(card);
        
        // اگه این کارت آس بود، این بازیکن حاکم میشه
        if (card.rank === 'A') {
          this.hakemId = playerId;
          player.isHakem = true;
          hakemFound = true;
        }
      }
    }

    // به حاکم تا ۱۰ کارت بده (برای تصمیم‌گیری بهتر)
    const hakem = this.players.get(this.hakemId);
    while (hakem.cards.length < 10 && cardIndex < this.deck.length) {
      hakem.cards.push(this.deck[cardIndex++]);
    }

    // مرتب کردن کارت‌های حاکم
    hakem.cards.sort(this.compareCards.bind(this));

    this.remainingDeck = this.deck.slice(cardIndex);
  }

  dealRemainingCards() {
    // پخش بقیه کارت‌ها تا همه به تعداد مشخص برسن
    const targetCount = this.config.cardsPerPlayer;
    
    let deckIndex = 0;
    for (const playerId of this.playerOrder) {
      const player = this.players.get(playerId);
      while (player.cards.length < targetCount && deckIndex < this.remainingDeck.length) {
        player.cards.push(this.remainingDeck[deckIndex++]);
      }
      // مرتب کردن کارت‌ها
      player.cards.sort(this.compareCards.bind(this));
    }
  }

  compareCards(a, b) {
    // اول بر اساس خال مرتب کن
    const suitOrder = this.hokm 
      ? [this.hokm, ...SUITS.filter(s => s !== this.hokm)]
      : SUITS;
    
    const suitDiff = suitOrder.indexOf(a.suit) - suitOrder.indexOf(b.suit);
    if (suitDiff !== 0) return suitDiff;
    
    // بعد بر اساس ارزش
    return RANK_VALUES[b.rank] - RANK_VALUES[a.rank];
  }

  // ─────────────────────────────────────────────────────────
  // شروع بازی
  // ─────────────────────────────────────────────────────────

  start() {
    if (this.started) return;
    
    this.started = true;
    this.phase = 'choosing_hokm';
    this.dealInitialCards();
    this.updateActivity();
  }

  determineHakem() {
    const hakem = this.players.get(this.hakemId);
    return hakem;
  }

  setHokm(playerId, suit) {
    if (playerId !== this.hakemId) {
      throw new Error('فقط حاکم می‌تواند حکم را انتخاب کند!');
    }

    if (!SUITS.includes(suit)) {
      throw new Error('خال نامعتبر است!');
    }

    this.hokm = suit;
    this.phase = 'playing';
    
    // نوبت بازی از حاکم شروع میشه
    this.currentTurn = this.playerOrder.indexOf(this.hakemId);
    
    this.updateActivity();
  }

  // ─────────────────────────────────────────────────────────
  // بازی کردن کارت
  // ─────────────────────────────────────────────────────────

  playCard(playerId, card) {
    // چک کردن نوبت
    const currentPlayerId = this.playerOrder[this.currentTurn];
    if (playerId !== currentPlayerId) {
      return { success: false, message: 'نوبت شما نیست!' };
    }

    const player = this.players.get(playerId);
    
    // چک کردن اینکه کارت در دست بازیکن هست
    const cardIndex = player.cards.findIndex(
      c => c.suit === card.suit && c.rank === card.rank
    );
    
    if (cardIndex === -1) {
      return { success: false, message: 'این کارت در دست شما نیست!' };
    }

    // اعتبارسنجی حرکت
    const validation = this.validateCardPlay(player, card);
    if (!validation.valid) {
      return { success: false, message: validation.message };
    }

    // حذف کارت از دست بازیکن
    player.cards.splice(cardIndex, 1);

    // اضافه کردن کارت به میز
    this.tableCards.push({ playerId, card });

    // اگه اولین کارت دسته، خالش رو ثبت کن
    if (this.tableCards.length === 1) {
      this.leadSuit = card.suit;
    }

    // نوبت بعدی
    this.currentTurn = (this.currentTurn + 1) % this.playerOrder.length;
    
    this.updateActivity();
    
    return { success: true };
  }

  validateCardPlay(player, card) {
    // اگه اولین کارت دسته هست، هر کارتی معتبره
    if (this.tableCards.length === 0) {
      return { valid: true };
    }

    // چک کردن قانون Follow Suit
    const hasLeadSuit = player.cards.some(c => c.suit === this.leadSuit);
    
    if (hasLeadSuit && card.suit !== this.leadSuit) {
      return { 
        valid: false, 
        message: 'شما باید هم‌خال بازی کنید!' 
      };
    }

    return { valid: true };
  }

  isTrickComplete() {
    return this.tableCards.length === this.config.players;
  }

  evaluateTrick() {
    let winnerIndex = 0;
    let winningCard = this.tableCards[0].card;

    for (let i = 1; i < this.tableCards.length; i++) {
      const currentCard = this.tableCards[i].card;
      
      if (this.isCardStronger(currentCard, winningCard)) {
        winningCard = currentCard;
        winnerIndex = i;
      }
    }

    const winnerId = this.tableCards[winnerIndex].playerId;
    const winner = this.players.get(winnerId);

    // اضافه کردن امتیاز
    if (this.config.hasTeams) {
      this.scores[winner.team]++;
    } else {
      this.scores.set(winnerId, this.scores.get(winnerId) + 1);
    }

    // نوبت بعدی از برنده شروع میشه
    this.currentTurn = this.playerOrder.indexOf(winnerId);

    return {
      playerId: winnerId,
      name: winner.name,
      team: winner.team
    };
  }

  isCardStronger(card1, card2) {
    // اگه کارت اول حکمه و کارت دوم نیست
    if (card1.suit === this.hokm && card2.suit !== this.hokm) {
      return true;
    }

    // اگه کارت دوم حکمه و کارت اول نیست
    if (card2.suit === this.hokm && card1.suit !== this.hokm) {
      return false;
    }

    // اگه هر دو حکم هستن یا هر دو هم‌خال با زمینه
    if (card1.suit === card2.suit) {
      return RANK_VALUES[card1.rank] > RANK_VALUES[card2.rank];
    }

    // اگه کارت اول هم‌خال با زمینه نیست، نمیتونه ببره
    if (card1.suit !== this.leadSuit) {
      return false;
    }

    return true;
  }

  clearTable() {
    this.tableCards = [];
    this.leadSuit = null;
  }

  isGameOver() {
    if (this.config.hasTeams) {
      return this.scores.teamA >= this.config.winScore || 
             this.scores.teamB >= this.config.winScore;
    } else {
      for (const score of this.scores.values()) {
        if (score >= this.config.winScore) {
          return true;
        }
      }
      return false;
    }
  }

  getFinalResults() {
    if (this.config.hasTeams) {
      const winner = this.scores.teamA >= this.config.winScore ? 'A' : 'B';
      return {
        winner: `تیم ${winner}`,
        scores: this.scores,
        players: this.getPlayersList()
      };
    } else {
      let maxScore = 0;
      let winnerId = null;
      
      this.scores.forEach((score, playerId) => {
        if (score > maxScore) {
          maxScore = score;
          winnerId = playerId;
        }
      });

      return {
        winner: this.getPlayerName(winnerId),
        winnerId,
        scores: Object.fromEntries(this.scores),
        players: this.getPlayersList()
      };
    }
  }

  // ─────────────────────────────────────────────────────────
  // دریافت وضعیت بازی
  // ─────────────────────────────────────────────────────────

  getPublicState(forPlayerId) {
    return {
      roomId: this.roomId,
      gameMode: this.gameMode,
      phase: this.phase,
      hokm: this.hokm,
      hakem: this.hakemId ? {
        id: this.hakemId,
        name: this.getPlayerName(this.hakemId)
      } : null,
      players: this.getPlayersList(),
      tableCards: this.tableCards,
      currentTurn: this.currentTurn,
      currentTurnName: this.getCurrentTurnName(),
      scores: this.config.hasTeams ? this.scores : Object.fromEntries(this.scores),
      myCards: this.players.get(forPlayerId)?.cards || [],
      isMyTurn: this.playerOrder[this.currentTurn] === forPlayerId
    };
  }

  updateActivity() {
    this.lastActivity = Date.now();
  }
}

module.exports = Game;