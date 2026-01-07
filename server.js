/**
 * Apex Evo Multiplayer Server
 * Supports both Online and LAN multiplayer modes
 */

const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const os = require('os');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
    cors: {
        origin: "*",
        methods: ["GET", "POST"]
    }
});

// Serve static files
app.use(express.static(__dirname));

// Game Configuration
const MAP_SIZE = 4000;
const TICK_RATE = 60;
const FOOD_COUNT = 300;
const MAX_PLAYERS_PER_ROOM = 20;

const TIERS = [
    { id: 0, name: "Microbe", nameAr: "ميكروب", emoji: "🦠", radius: 15, speed: 250, xpReq: 100, foodValue: 20 },
    { id: 1, name: "Insect", nameAr: "حشرة", emoji: "🪲", radius: 25, speed: 220, xpReq: 300, foodValue: 50 },
    { id: 2, name: "Hunter", nameAr: "صياد", emoji: "🦊", radius: 40, speed: 200, xpReq: 800, foodValue: 150 },
    { id: 3, name: "Beast", nameAr: "وحش", emoji: "🦁", radius: 60, speed: 180, xpReq: 2000, foodValue: 400 },
    { id: 4, name: "Titan", nameAr: "عملاق", emoji: "🦖", radius: 100, speed: 150, xpReq: Infinity, foodValue: 1000 }
];

const FOOD_TYPES = [
    { id: 'orb', emoji: '🔹', radius: 5, xp: 10 },
    { id: 'star', emoji: '⭐', radius: 8, xp: 25 },
];

// Game State
const rooms = new Map();

// Create default public rooms on startup
function createDefaultRooms() {
    const defaultRooms = [
        { name: '🌍 Public Server 1', isLAN: false },
        { name: '🌍 Public Server 2', isLAN: false },
        { name: '🎮 Beginner Arena', isLAN: false }
    ];

    defaultRooms.forEach((roomData, index) => {
        const roomId = `public_${index + 1}`;
        const room = new GameRoom(roomId, roomData.name, roomData.isLAN);
        room.isPublic = true; // Mark as public (never deleted)
        rooms.set(roomId, room);
        console.log(`Created public room: ${roomData.name}`);
    });
}

// Get local IP for LAN
function getLocalIP() {
    const interfaces = os.networkInterfaces();
    for (const name of Object.keys(interfaces)) {
        for (const iface of interfaces[name]) {
            if (iface.family === 'IPv4' && !iface.internal) {
                return iface.address;
            }
        }
    }
    return 'localhost';
}

// Room Class
class GameRoom {
    constructor(id, name, isLAN = false) {
        this.id = id;
        this.name = name;
        this.isLAN = isLAN;
        this.players = new Map();
        this.food = [];
        this.blackHoles = [];
        this.bushes = [];
        this.lastUpdate = Date.now();

        this.initEnvironment();
    }

    initEnvironment() {
        // Spawn Food
        for (let i = 0; i < FOOD_COUNT; i++) {
            this.spawnFood();
        }

        // Spawn Black Holes
        for (let i = 0; i < 10; i++) {
            this.blackHoles.push({
                x: Math.random() * MAP_SIZE,
                y: Math.random() * MAP_SIZE,
                radius: 50
            });
        }

        // Spawn Bushes
        for (let i = 0; i < 20; i++) {
            this.bushes.push({
                x: Math.random() * MAP_SIZE,
                y: Math.random() * MAP_SIZE,
                radius: 80 + Math.random() * 50
            });
        }
    }

    spawnFood() {
        const type = FOOD_TYPES[Math.random() > 0.8 ? 1 : 0];
        this.food.push({
            id: Math.random().toString(36).substr(2, 9),
            type: 'food',
            foodType: type,
            x: Math.random() * MAP_SIZE,
            y: Math.random() * MAP_SIZE,
            radius: type.radius,
            emoji: type.emoji,
            xp: type.xp
        });
    }

    addPlayer(socket, playerName) {
        const player = {
            id: socket.id,
            name: playerName || 'Player',
            x: MAP_SIZE / 2 + (Math.random() - 0.5) * 500,
            y: MAP_SIZE / 2 + (Math.random() - 0.5) * 500,
            tierIdx: 0,
            xp: 0,
            score: 0,
            vx: 0,
            vy: 0,
            hidden: false,
            targetX: 0,
            targetY: 0
        };
        this.players.set(socket.id, player);
        return player;
    }

    removePlayer(socketId) {
        this.players.delete(socketId);
    }

    update(dt) {
        // Update player positions based on input
        for (const [id, player] of this.players) {
            const tier = TIERS[player.tierIdx];
            const speed = tier.speed;

            // Calculate direction to target
            const dx = player.targetX - player.x;
            const dy = player.targetY - player.y;
            const dist = Math.sqrt(dx * dx + dy * dy);

            if (dist > 10) {
                player.vx = (dx / dist) * speed;
                player.vy = (dy / dist) * speed;
            } else {
                player.vx = 0;
                player.vy = 0;
            }

            player.x += player.vx * dt;
            player.y += player.vy * dt;

            // Boundaries
            player.x = Math.max(0, Math.min(MAP_SIZE, player.x));
            player.y = Math.max(0, Math.min(MAP_SIZE, player.y));

            // Bush check
            player.hidden = false;
            for (const bush of this.bushes) {
                const d = Math.hypot(player.x - bush.x, player.y - bush.y);
                if (d < bush.radius) player.hidden = true;
            }

            // Black hole teleport
            for (const bh of this.blackHoles) {
                const d = Math.hypot(player.x - bh.x, player.y - bh.y);
                if (d < bh.radius * 0.5) {
                    player.x = Math.random() * MAP_SIZE;
                    player.y = Math.random() * MAP_SIZE;
                }
            }

            // Level up check
            if (player.xp >= tier.xpReq && player.tierIdx < TIERS.length - 1) {
                player.tierIdx++;
                player.xp = 0;
            }
        }

        // Player vs Food collision
        for (const [id, player] of this.players) {
            const playerRadius = TIERS[player.tierIdx].radius;

            for (let i = this.food.length - 1; i >= 0; i--) {
                const food = this.food[i];
                const dist = Math.hypot(player.x - food.x, player.y - food.y);

                if (dist < (playerRadius + food.radius) * 0.8) {
                    player.xp += food.xp;
                    player.score += food.xp;
                    this.food.splice(i, 1);
                    this.spawnFood();
                }
            }
        }

        // Player vs Player collision
        const playerArray = Array.from(this.players.values());
        for (let i = 0; i < playerArray.length; i++) {
            for (let j = i + 1; j < playerArray.length; j++) {
                const p1 = playerArray[i];
                const p2 = playerArray[j];

                if (p1.hidden || p2.hidden) continue;

                const dist = Math.hypot(p1.x - p2.x, p1.y - p2.y);
                const r1 = TIERS[p1.tierIdx].radius;
                const r2 = TIERS[p2.tierIdx].radius;

                if (dist < (r1 + r2) * 0.8) {
                    if (p1.tierIdx > p2.tierIdx) {
                        // p1 eats p2
                        p1.xp += TIERS[p2.tierIdx].foodValue;
                        p1.score += TIERS[p2.tierIdx].foodValue;
                        this.respawnPlayer(p2);
                        io.to(p2.id).emit('died', { killerName: p1.name, killerTier: TIERS[p1.tierIdx] });
                    } else if (p2.tierIdx > p1.tierIdx) {
                        // p2 eats p1
                        p2.xp += TIERS[p1.tierIdx].foodValue;
                        p2.score += TIERS[p1.tierIdx].foodValue;
                        this.respawnPlayer(p1);
                        io.to(p1.id).emit('died', { killerName: p2.name, killerTier: TIERS[p2.tierIdx] });
                    }
                }
            }
        }
    }

    respawnPlayer(player) {
        player.x = MAP_SIZE / 2 + (Math.random() - 0.5) * 500;
        player.y = MAP_SIZE / 2 + (Math.random() - 0.5) * 500;
        player.tierIdx = 0;
        player.xp = 0;
        player.hidden = false;
    }

    getState() {
        return {
            players: Array.from(this.players.values()),
            food: this.food,
            blackHoles: this.blackHoles,
            bushes: this.bushes
        };
    }
}

// Socket.IO Connection Handling
io.on('connection', (socket) => {
    console.log(`Player connected: ${socket.id}`);
    let currentRoom = null;

    // Get room list
    socket.on('getRooms', (callback) => {
        const roomList = Array.from(rooms.values()).map(room => ({
            id: room.id,
            name: room.name,
            isLAN: room.isLAN,
            playerCount: room.players.size,
            maxPlayers: MAX_PLAYERS_PER_ROOM
        }));
        callback(roomList);
    });

    // Create room
    socket.on('createRoom', ({ roomName, playerName, isLAN }, callback) => {
        const roomId = Math.random().toString(36).substr(2, 9);
        const room = new GameRoom(roomId, roomName || 'Game Room', isLAN);
        rooms.set(roomId, room);

        socket.join(roomId);
        currentRoom = room;
        const player = room.addPlayer(socket, playerName);

        callback({ success: true, roomId, player, serverIP: getLocalIP() });
        console.log(`Room created: ${roomId} by ${playerName}`);
    });

    // Join room
    socket.on('joinRoom', ({ roomId, playerName }, callback) => {
        const room = rooms.get(roomId);
        if (!room) {
            callback({ success: false, error: 'Room not found' });
            return;
        }
        if (room.players.size >= MAX_PLAYERS_PER_ROOM) {
            callback({ success: false, error: 'Room is full' });
            return;
        }

        socket.join(roomId);
        currentRoom = room;
        const player = room.addPlayer(socket, playerName);

        // Notify other players
        socket.to(roomId).emit('playerJoined', { player });

        callback({ success: true, roomId, player, state: room.getState() });
        console.log(`${playerName} joined room: ${roomId}`);
    });

    // Player input
    socket.on('input', ({ targetX, targetY }) => {
        if (!currentRoom) return;
        const player = currentRoom.players.get(socket.id);
        if (player) {
            player.targetX = targetX;
            player.targetY = targetY;
        }
    });

    // Respawn request
    socket.on('respawn', () => {
        if (!currentRoom) return;
        const player = currentRoom.players.get(socket.id);
        if (player) {
            currentRoom.respawnPlayer(player);
        }
    });

    // Leave room
    socket.on('leaveRoom', () => {
        if (currentRoom) {
            currentRoom.removePlayer(socket.id);
            socket.to(currentRoom.id).emit('playerLeft', { playerId: socket.id });
            socket.leave(currentRoom.id);

            // Remove empty rooms (but not public ones)
            if (currentRoom.players.size === 0 && !currentRoom.isPublic) {
                rooms.delete(currentRoom.id);
                console.log(`Room deleted: ${currentRoom.id}`);
            }
            currentRoom = null;
        }
    });

    // Disconnect
    socket.on('disconnect', () => {
        console.log(`Player disconnected: ${socket.id}`);
        if (currentRoom) {
            currentRoom.removePlayer(socket.id);
            socket.to(currentRoom.id).emit('playerLeft', { playerId: socket.id });

            if (currentRoom.players.size === 0 && !currentRoom.isPublic) {
                rooms.delete(currentRoom.id);
                console.log(`Room deleted: ${currentRoom.id}`);
            }
        }
    });
});

// Game Loop
setInterval(() => {
    const dt = 1 / TICK_RATE;

    for (const [roomId, room] of rooms) {
        room.update(dt);

        // Send state to all players in room
        io.to(roomId).emit('gameState', room.getState());
    }
}, 1000 / TICK_RATE);

// API endpoint for server info
app.get('/api/info', (req, res) => {
    res.json({
        serverIP: getLocalIP(),
        port: PORT,
        rooms: Array.from(rooms.values()).map(r => ({
            id: r.id,
            name: r.name,
            players: r.players.size
        }))
    });
});

// Start server
const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => {
    // Create default public rooms
    createDefaultRooms();

    console.log('═══════════════════════════════════════════════');
    console.log('    🎮 Apex Evo Multiplayer Server Running');
    console.log('═══════════════════════════════════════════════');
    console.log(`    📍 Local:   http://localhost:${PORT}`);
    console.log(`    🌐 LAN:     http://${getLocalIP()}:${PORT}`);
    console.log('═══════════════════════════════════════════════');
    console.log('    Public rooms created and ready!');
    console.log('═══════════════════════════════════════════════');
});
