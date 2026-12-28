// FILE: server/config/db.js
import mongoose from "mongoose";

const MAX_RETRIES = 5;
const RETRY_DELAY_MS = 5000;

let retryTimer;
let closing = false;
function stopRetries() {
  closing = true;
  clearTimeout(retryTimer);
}
process.once("SIGTERM", stopRetries);
process.once("SIGINT", stopRetries);
const connectDB = async (retryCount = 0) => {
  try {
    const uri = process.env.MONGODB_URI;

    if (!uri) {
      throw new Error("MONGODB_URI is not defined in .env");
    }

    const conn = await mongoose.connect(uri, {
      serverSelectionTimeoutMS: 10000,
    });

    console.log(
      `MongoDB Connected: ${conn.connection.host} | DB: ${conn.connection.name}`,
    );
    if (conn.connection.name === "test") {
      console.warn(
        "[db] WARNING: using the default 'test' database. Put an explicit DB name in MONGODB_URI.",
      );
    }
  } catch {
    if (closing) return;
    console.error("MongoDB connection failed. Check database settings and availability.");

    if (retryCount < MAX_RETRIES) {
      console.log(
        `Retrying MongoDB connection in ${RETRY_DELAY_MS / 1000}s... (attempt ${retryCount + 1}/${MAX_RETRIES})`,
      );
      retryTimer = setTimeout(() => connectDB(retryCount + 1), RETRY_DELAY_MS);
    } else {
      // Only exit after genuinely exhausting retries — this is a real
      // configuration problem (wrong URI, IP not whitelisted, etc.), not a
      // transient blip, so a clean restart by the process manager is correct here.
      console.error(
        "MongoDB connection failed after maximum retries. Exiting.",
      );
      process.exit(1);
    }
  }
};

// After the initial connection, the driver owns reconnects, including failover.
// A second connect here would race the initial retry loop and intentional shutdown.
mongoose.connection.on("error", () => console.error("MongoDB connection error."));

export default connectDB;
