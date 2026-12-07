// ---------------------------------------------------------------
// Game server: Node.js + Colyseus
// The SERVER is the authority. Clients only send what keys they
// press; the server moves the players and tells everyone the result.
// This is the key idea of every MMO (it stops cheating).
// ---------------------------------------------------------------
const http = require("http");
const path = require("path");
const express = require("express");
const { Server, Room } = require("colyseus");
const { WebSocketTransport } = require("@colyseus/ws-transport");
const { Schema, MapSchema, defineTypes } = require("@colyseus/schema");

// ---- Shared state (automatically synced to every client) ------
class Player extends Schema {
  constructor() {
    super();
    this.name = "Hero";
    this.x = 0;
    this.z = 0;
    this.rot = 0; // facing angle in radians
  }
}
defineTypes(Player, {
  name: "string",
  x: "number",
  z: "number",
  rot: "number",
});

class WorldState extends Schema {
  constructor() {
    super();
    this.players = new MapSchema();
  }
}
defineTypes(WorldState, {
  players: { map: Player },
});

// ---- Game settings --------------------------------------------
const MOVE_SPEED = 6; // units per second
const WORLD_LIMIT = 48; // keep players inside the 100x100 map
const TICK_RATE = 20; // server updates per second

// ---- The world "room" -----------------------------------------
class WorldRoom extends Room {
  onCreate() {
    this.setState(new WorldState());
    this.maxClients = 100;
    this.inputs = new Map(); // sessionId -> {x, z} direction

    // Client sends its movement direction (-1, 0 or 1 on each axis)
    this.onMessage("input", (client, msg) => {
      let dx = Number(msg.x) || 0;
      let dz = Number(msg.z) || 0;
      dx = Math.max(-1, Math.min(1, dx));
      dz = Math.max(-1, Math.min(1, dz));
      this.inputs.set(client.sessionId, { x: dx, z: dz });
    });

    // Chat: sanitise, limit length, broadcast to everyone
    this.onMessage("chat", (client, msg) => {
      const player = this.state.players.get(client.sessionId);
      if (!player) return;
      const text = String(msg.text || "").trim().slice(0, 200);
      if (!text) return;
      this.broadcast("chat", { from: player.name, text });
    });

    // The game loop: runs on the server 20 times a second
    this.setSimulationInterval((deltaMs) => {
      const dt = deltaMs / 1000;
      this.state.players.forEach((player, id) => {
        const input = this.inputs.get(id);
        if (!input || (input.x === 0 && input.z === 0)) return;

        // normalise so diagonal movement isn't faster
        const len = Math.hypot(input.x, input.z);
        const vx = (input.x / len) * MOVE_SPEED;
        const vz = (input.z / len) * MOVE_SPEED;

        player.x = Math.max(-WORLD_LIMIT, Math.min(WORLD_LIMIT, player.x + vx * dt));
        player.z = Math.max(-WORLD_LIMIT, Math.min(WORLD_LIMIT, player.z + vz * dt));
        player.rot = Math.atan2(vx, vz);
      });
    }, 1000 / TICK_RATE);
  }

  onJoin(client, options) {
    const player = new Player();
    const name = String((options && options.name) || "").trim().slice(0, 16);
    player.name = name || "Hero" + Math.floor(Math.random() * 1000);
    player.x = (Math.random() - 0.5) * 10;
    player.z = (Math.random() - 0.5) * 10;
    this.state.players.set(client.sessionId, player);
    this.broadcast("chat", { from: "Server", text: `${player.name} joined the world` });
  }

  onLeave(client) {
    const player = this.state.players.get(client.sessionId);
    if (player) this.broadcast("chat", { from: "Server", text: `${player.name} left` });
    this.state.players.delete(client.sessionId);
    this.inputs.delete(client.sessionId);
  }
}

// ---- Start everything ------------------------------------------
const app = express();
app.get("/", (req, res) => res.sendFile(path.join(__dirname, "index.html")));

const httpServer = http.createServer(app);
const gameServer = new Server({
  transport: new WebSocketTransport({ server: httpServer }),
});
gameServer.define("world", WorldRoom);

const PORT = process.env.PORT || 2567;
gameServer.listen(PORT).then(() => {
  console.log(`Game running at http://localhost:${PORT}`);
});
