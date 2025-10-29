import express from "express";
import { WebSocketServer } from "ws";
import cors from "cors";

const app = express();
app.use(cors());
const PORT = 8080;

const server = app.listen(PORT, "0.0.0.0", () => {
  console.log(`Signaling server: ws://10.10.13.30:${PORT}`);
});

const wss = new WebSocketServer({ server });
let users = {};

wss.on("connection", (ws) => {
  const userId = Math.random().toString(36).substring(2, 9);
  users[userId] = ws;

  ws.send(JSON.stringify({ type: "WELCOME", id: userId }));
  console.log(`User connected: ${userId}`);

  ws.on("message", (msg) => {
    let data;
    try {
      data = JSON.parse(msg);
    } catch (e) {
      return;
    }

    const target = users[data.target];
    if (!target) return;

    if (data.type === "CALL_USER") {
      target.send(
        JSON.stringify({
          type: "INCOMING_CALL",
          from: data.from,
          sdp: data.sdp,
        })
      );
    }
    if (data.type === "ANSWER_CALL") {
      target.send(JSON.stringify({ type: "CALL_ACCEPTED", sdp: data.sdp }));
    }
    if (data.type === "ICE_CANDIDATE") {
      target.send(
        JSON.stringify({ type: "ICE_CANDIDATE", candidate: data.candidate })
      );
    }
  });

  ws.on("close", () => {
    delete users[userId];
    console.log(`User ${userId} disconnected`);
  });
});
