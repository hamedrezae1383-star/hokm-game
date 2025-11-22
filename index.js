/**
 * 🎮 HOKM GAME - Main Server
 * سرور اصلی بازی حکم - پشتیبانی از ۲ تا ۵ نفر
 */

const express = require('express');
const { createServer } = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const { v4: uuidv4 } = require('uuid');
const Game = require('./game');

// ═══════════════════════════════════════════════════════════
// تنظیمات سرور
// ═══════════════════════════════════════════════════════════

const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer, {
  cors: {
    origin: "*", // در پروداکشن آدرس دقیق Netlify رو بذار
    methods: ["GET", "POST"]
  }
});

const PORT = process.env.PORT || 3000;

// Middleware
app.use(cors());
app.use(express.json());

// ═══════════════════════════════════════════════════════════
// متغیرهای سراسری
// ═══════════════════════════════════════════════════════════

const games = new Map(); // ذخیره تمام بازی‌های فعال
const playerSockets = new Map(); // نگهداری socket هر بازیکن

// ═══════════════════════════════════════════════════════════
// Health Check (برای Render.com)
// ═══════════════════════════════════════════════════════════

app.get('/', (req, res) => {
  res.json({
    status: 'online',
    service: 'Hokm Game Server',
    activeGames: games.size,
    activePlayers: playerSockets.size,
    timestamp: new Date().toISOString()
  });
});

app.get('/health', (req, res) => {
  res.json({ status: 'OK', uptime: process.uptime() });
});

// ═══════════════════════════════════════════════════════════
// Keep-Alive Endpoint (برای UptimeRobot)
// ═══════════════════════════════════════════════════════════

app.get('/ping', (req, res) => {
  res.send('pong');
});

// ═══════════════════════════════════════════════════════════
// پاکسازی خودکار اتاق‌های قدیمی
// ═══════════════════════════════════════════════════════════

setInterval(() => {
  const now = Date.now();
  const INACTIVE_TIMEOUT = 60 * 60 * 1000; // ۱ ساعت

  games.forEach((game, roomId) => {
    if (now - game.lastActivity > INACTIVE_TIMEOUT) {
      console.log(`🧹 Cleaning inactive room: ${roomId}`);
      games.delete(roomId);
    }
  });
}, 5 * 60 * 1000); // هر ۵ دقیقه چک کن

// ═══════════════════════════════════════════════════════════
// Socket.io Event Handlers
// ═══════════════════════════════════════════════════════════

io.on('connection', (socket) => {
  console.log(`✅ New connection: ${socket.id}`);

  // ─────────────────────────────────────────────────────────
  // 📍 ایجاد اتاق جدید
  // ─────────────────────────────────────────────────────────
  socket.on('create_room', ({ playerName, gameMode }) => {
    try {
      const roomId = generateRoomCode();
      const playerId = uuidv4();
      
      const game = new Game(roomId, gameMode);
      game.addPlayer(playerId, playerName, socket.id);
      
      games.set(roomId, game);
      playerSockets.set(socket.id, { playerId, roomId });
      
      socket.join(roomId);
      
      socket.emit('room_created', {
        success: true,
        roomId,
        playerId,
        playerToken: playerId, // برای reconnect
        gameState: game.getPublicState(playerId)
      });

      console.log(`🎮 Room created: ${roomId} by ${playerName} (${gameMode})`);
    } catch (error) {
      socket.emit('error', { message: error.message });
    }
  });

  // ─────────────────────────────────────────────────────────
  // 🚪 پیوستن به اتاق
  // ─────────────────────────────────────────────────────────
  socket.on('join_room', ({ roomId, playerName, playerToken }) => {
    try {
      const game = games.get(roomId);
      
      if (!game) {
        return socket.emit('error', { message: 'اتاق یافت نشد!' });
      }

      let playerId;

      // اگر playerToken داشت (reconnect)
      if (playerToken && game.hasPlayer(playerToken)) {
        playerId = playerToken;
        game.reconnectPlayer(playerId, socket.id);
        console.log(`🔄 Player reconnected: ${playerName}`);
      } else {
        // بازیکن جدید
        if (game.isFull()) {
          return socket.emit('error', { message: 'اتاق پر است!' });
        }
        
        playerId = uuidv4();
        game.addPlayer(playerId, playerName, socket.id);
        console.log(`➕ Player joined: ${playerName}`);
      }

      playerSockets.set(socket.id, { playerId, roomId });
      socket.join(roomId);

      // به خود بازیکن
      socket.emit('room_joined', {
        success: true,
        roomId,
        playerId,
        playerToken: playerId,
        gameState: game.getPublicState(playerId)
      });

      // به بقیه بازیکنان
      socket.to(roomId).emit('player_joined', {
        playerName,
        playerCount: game.getPlayerCount(),
        players: game.getPlayersList()
      });

      // اگه اتاق کامل شد، بازی رو شروع کن
      if (game.isFull() && !game.isStarted()) {
        setTimeout(() => startGame(roomId), 2000);
      }

    } catch (error) {
      socket.emit('error', { message: error.message });
    }
  });

  // ─────────────────────────────────────────────────────────
  // 👑 انتخاب حکم توسط حاکم
  // ─────────────────────────────────────────────────────────
  socket.on('choose_hokm', ({ suit }) => {
    try {
      const { playerId, roomId } = playerSockets.get(socket.id) || {};
      if (!roomId) return;

      const game = games.get(roomId);
      if (!game) return;

      game.setHokm(playerId, suit);

      // اعلام حکم به همه
      io.to(roomId).emit('hokm_chosen', {
        suit,
        hakem: game.getHakemName()
      });

      // پخش کارت‌های باقیمانده
      game.dealRemainingCards();

      // ارسال کارت‌ها به همه
      game.players.forEach((player, pId) => {
        const socketId = player.socketId;
        if (socketId) {
          io.to(socketId).emit('cards_dealt', {
            cards: player.cards,
            gameState: game.getPublicState(pId)
          });
        }
      });

      console.log(`👑 Hokm chosen: ${suit} in room ${roomId}`);

    } catch (error) {
      socket.emit('error', { message: error.message });
    }
  });

  // ─────────────────────────────────────────────────────────
  // 🎴 بازی کردن کارت
  // ─────────────────────────────────────────────────────────
  socket.on('play_card', ({ card }) => {
    try {
      const { playerId, roomId } = playerSockets.get(socket.id) || {};
      if (!roomId) return;

      const game = games.get(roomId);
      if (!game) return;

      // اعتبارسنجی و بازی کارت
      const result = game.playCard(playerId, card);

      if (!result.success) {
        return socket.emit('error', { message: result.message });
      }

      // اعلام کارت بازی شده به همه
      io.to(roomId).emit('card_played', {
        playerId,
        playerName: game.getPlayerName(playerId),
        card,
        tableCards: game.tableCards,
        gameState: game.getPublicState(playerId)
      });

      // اگه دست کامل شد
      if (game.isTrickComplete()) {
        setTimeout(() => {
          const winner = game.evaluateTrick();
          
          io.to(roomId).emit('trick_won', {
            winnerId: winner.playerId,
            winnerName: winner.name,
            points: game.scores
          });

          game.clearTable();

          // اگه بازی تموم شد
          if (game.isGameOver()) {
            const finalResult = game.getFinalResults();
            io.to(roomId).emit('game_over', finalResult);
            console.log(`🏆 Game over in room ${roomId}`);
          } else {
            // دست بعدی
            io.to(roomId).emit('next_trick', {
              currentTurn: game.getCurrentTurnName(),
              gameState: game.getPublicState(playerId)
            });
          }
        }, 3000); // ۳ ثانیه وقت بده کارت‌ها رو ببینن
      }

    } catch (error) {
      socket.emit('error', { message: error.message });
    }
  });

  // ─────────────────────────────────────────────────────────
  // 💓 Heartbeat (ضربان قلب)
  // ─────────────────────────────────────────────────────────
  socket.on('heartbeat', () => {
    const { roomId } = playerSockets.get(socket.id) || {};
    if (roomId) {
      const game = games.get(roomId);
      if (game) {
        game.updateActivity();
      }
    }
  });

  // ─────────────────────────────────────────────────────────
  // 🔌 قطع اتصال
  // ─────────────────────────────────────────────────────────
  socket.on('disconnect', () => {
    const playerData = playerSockets.get(socket.id);
    
    if (playerData) {
      const { playerId, roomId } = playerData;
      const game = games.get(roomId);

      if (game) {
        game.disconnectPlayer(playerId);
        
        socket.to(roomId).emit('player_disconnected', {
          playerId,
          playerName: game.getPlayerName(playerId),
          message: 'بازیکن قطع شد. ۳۰ ثانیه برای بازگشت فرصت دارد.'
        });

        // اگه ۳۰ ثانیه برنگشت، بازی رو لغو کن
        setTimeout(() => {
          if (game && !game.isPlayerConnected(playerId)) {
            io.to(roomId).emit('game_cancelled', {
              reason: 'یک بازیکن بازنگشت.'
            });
            games.delete(roomId);
            console.log(`❌ Game cancelled: ${roomId}`);
          }
        }, 30000);
      }

      playerSockets.delete(socket.id);
    }

    console.log(`❌ Disconnected: ${socket.id}`);
  });
});

// ═══════════════════════════════════════════════════════════
// توابع کمکی
// ═══════════════════════════════════════════════════════════

function generateRoomCode() {
  return Math.floor(1000 + Math.random() * 9000).toString();
}

function startGame(roomId) {
  const game = games.get(roomId);
  if (!game) return;

  game.start();

  // تعیین حاکم
  const hakem = game.determineHakem();

  io.to(roomId).emit('game_started', {
    message: 'بازی شروع شد!',
    players: game.getPlayersList()
  });

  io.to(roomId).emit('hakem_selected', {
    hakemId: hakem.id,
    hakemName: hakem.name
  });

  // کارت‌های اولیه به حاکم
  const hakemSocket = hakem.socketId;
  io.to(hakemSocket).emit('choose_hokm_request', {
    cards: hakem.cards,
    message: 'شما حاکم هستید! حکم را انتخاب کنید.'
  });

  console.log(`🎮 Game started in room ${roomId}, Hakem: ${hakem.name}`);
}

// ═══════════════════════════════════════════════════════════
// Start Server
// ═══════════════════════════════════════════════════════════

httpServer.listen(PORT, () => {
  console.log(`
╔════════════════════════════════════════╗
║   🎮 HOKM GAME SERVER RUNNING 🎮      ║
╠════════════════════════════════════════╣
║   Port: ${PORT}                       
║   Environment: ${process.env.NODE_ENV || 'development'}
║   Time: ${new Date().toLocaleString('fa-IR')}
╚════════════════════════════════════════╝
  `);
});

// مدیریت خطاهای غیرمنتظره
process.on('uncaughtException', (error) => {
  console.error('💥 Uncaught Exception:', error);
});

process.on('unhandledRejection', (reason, promise) => {
  console.error('💥 Unhandled Rejection at:', promise, 'reason:', reason);
});