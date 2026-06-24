const lobbies = {};

function startRound(lobbyId, io) {
  if (!lobbies[lobbyId] || lobbies[lobbyId].players.length === 0) return;

  lobbies[lobbyId].roundTime = 120; // Reset timer
  lobbies[lobbyId].chosenWord = ""; // Reset word

  const drawer = lobbies[lobbyId].currentDrawer;

  // Notify clients of the new drawer
  io.to(lobbyId).emit("start-round", { drawer });

  // Clear any existing timer when starting a new round
  if (lobbies[lobbyId].timer) {
    clearInterval(lobbies[lobbyId].timer);
    lobbies[lobbyId].timer = null;
  }
}

function startTimer(lobbyId, io) {
  if (!lobbies[lobbyId]) return;

  lobbies[lobbyId].roundTime = 120;

  // Clear any existing timer just in case
  if (lobbies[lobbyId].timer) {
    clearInterval(lobbies[lobbyId].timer);
  }

  lobbies[lobbyId].timer = setInterval(() => {
    if (!lobbies[lobbyId]) return; // Guard in case lobby is deleted during timer tick
    lobbies[lobbyId].roundTime -= 1;
    io.to(lobbyId).emit("update-timer", lobbies[lobbyId].roundTime);

    if (lobbies[lobbyId].roundTime <= 0) {
      clearInterval(lobbies[lobbyId].timer);
      lobbies[lobbyId].timer = null;
      nextTurn(lobbyId, io);
    }
  }, 1000);
}

function nextTurn(lobbyId, io) {
  if (!lobbies[lobbyId]) return;
  const players = lobbies[lobbyId].players;
  if (!players.length) return;

  const currentIndex = players.findIndex((p) => p.id === lobbies[lobbyId].currentDrawer);
  const nextIndex = (currentIndex + 1) % players.length;

  // Assign the next drawer
  lobbies[lobbyId].currentDrawer = players[nextIndex].id;
  startRound(lobbyId, io);
}

module.exports = (io) => {
  io.on("connection", (socket) => {
    console.log(`User ${socket.id} connected`);

    socket.on("join-lobby", ({ lobbyId, username }) => {
      socket.join(lobbyId);

      if (!lobbies[lobbyId]) {
        lobbies[lobbyId] = { players: [], currentDrawer: null, roundTime: 120, chosenWord: "" };
      }

      // Check if player already exists in lobby
      const existingPlayer = lobbies[lobbyId].players.find((p) => p.username === username);
      if (!existingPlayer) {
        lobbies[lobbyId].players.push({ id: socket.id, username });
      } else {
        // Update their socket ID if they reconnected
        existingPlayer.id = socket.id;
      }

      // Assign first drawer if none exists
      if (!lobbies[lobbyId].currentDrawer) {
        lobbies[lobbyId].currentDrawer = socket.id;
        startRound(lobbyId, io);
      }

      // Notify all players in the lobby
      io.to(lobbyId).emit("update-players", lobbies[lobbyId].players);
      console.log(`User ${username} joined lobby ${lobbyId}`);
    });

    socket.on("choose-word", ({ lobbyId, word }) => {
      console.log(`📥 Received "choose-word" for lobby ${lobbyId}: "${word}"`);
      if (lobbies[lobbyId] && socket.id === lobbies[lobbyId].currentDrawer) {
        lobbies[lobbyId].chosenWord = word;
        console.log(` Stored chosen word: "${lobbies[lobbyId].chosenWord}"`);
        
        io.to(lobbyId).emit("word-chosen", { wordLength: word.length });
        
        // Start the timer only after the word is chosen
        startTimer(lobbyId, io);
      }
    });

    // Drawing events
    socket.on("start-drawing", ({ lobbyId, x, y }) => {
      if (!lobbies[lobbyId] || socket.id !== lobbies[lobbyId].currentDrawer) return;
      socket.to(lobbyId).emit("start-drawing", { x, y });
    });

    socket.on("drawing", ({ lobbyId, x, y }) => {
      if (!lobbies[lobbyId] || socket.id !== lobbies[lobbyId].currentDrawer) return;
      socket.to(lobbyId).emit("drawing", { x, y });
    });

    // Chat
    socket.on("send-message", ({ text, sender, lobbyId }) => {
      if (!lobbyId || !lobbies[lobbyId]) return;

      const messageData = { text, sender };
      console.log(`🔹 Sending message in lobby ${lobbyId}:`, messageData);
      
      // BROADCAST BUG FIX: Only broadcast to this specific lobby room, NOT globally via io.emit!
      io.to(lobbyId).emit("receive-message", messageData);

      // Guard: Drawer cannot guess the word (protection for drawer)
      const isDrawer = (socket.id === lobbies[lobbyId].currentDrawer);
      if (isDrawer) {
        console.log(`Drawer ${sender} sent chat message, bypassing winner check`);
        return;
      }

      console.log(`Checking message "${text}" against chosen word "${lobbies[lobbyId]?.chosenWord}"`);
      // Check if the message matches the chosen word (case insensitive)
      if (lobbies[lobbyId].chosenWord && text.toLowerCase() === lobbies[lobbyId].chosenWord.toLowerCase()) {
        console.log(`🎉 Winner detected: ${sender} guessed "${text}"`);
        io.to(lobbyId).emit("winner-announced", { winner: sender, word: lobbies[lobbyId].chosenWord });

        // Stop current timer immediately upon guess
        if (lobbies[lobbyId].timer) {
          clearInterval(lobbies[lobbyId].timer);
          lobbies[lobbyId].timer = null;
        }

        // Wait 7 seconds before moving to the next turn
        setTimeout(() => {
          nextTurn(lobbyId, io);
        }, 7000);
      }
    });

    socket.on("disconnect", () => {
      console.log(`User ${socket.id} disconnected`);
      Object.keys(lobbies).forEach((lobbyId) => {
        const lobby = lobbies[lobbyId];
        if (!lobby) return;

        // Filter out disconnected player
        const wasPlayer = lobby.players.some((p) => p.id === socket.id);
        lobby.players = lobby.players.filter((p) => p.id !== socket.id);

        if (wasPlayer) {
          io.to(lobbyId).emit("update-players", lobby.players);

          // If the disconnected player was the drawer, move to next turn
          if (lobby.currentDrawer === socket.id) {
            if (lobby.timer) {
              clearInterval(lobby.timer);
              lobby.timer = null;
            }
            if (lobby.players.length > 0) {
              // Assign drawer to first player in list and start round
              lobby.currentDrawer = lobby.players[0].id;
              startRound(lobbyId, io);
            } else {
              lobby.currentDrawer = null;
            }
          }

          // Clean up empty lobbies
          if (lobby.players.length === 0) {
            if (lobby.timer) {
              clearInterval(lobby.timer);
            }
            delete lobbies[lobbyId];
          }
        }
      });
    });
  });
};
