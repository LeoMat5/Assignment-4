import express, { Express, Request, Response } from "express"
import transactionsRouter from "./src/routes/transactions"
import { validateTransactionStorage } from "./src/transactionStorage"
import morgan from "morgan"
import path from "path"
import mongoose, { Connection } from "mongoose"
import cors, {CorsOptions} from 'cors'
import dotenv from "dotenv"
import pool from "./src/PostgreSQL/postgres"

// Config and init
dotenv.config()
const app: Express = express()
const port: number = 1234

const mongoDB: string = "mongodb://127.0.0.1:27017/assignment_4"
const database: Connection = mongoose.connection
database.on("error", console.error.bind(console, "MongoDB connection error"))

// // Middleware
app.use(express.json())
app.use(express.urlencoded({extended: false}))
app.use(morgan("dev"))
if (process.env.NODE_ENV === "development") {
  const corsOptions: CorsOptions = {
    origin: "http://localhost:3000",
    optionsSuccessStatus: 200
  }
  app.use(cors(corsOptions))
}

app.use("/api/transactions", transactionsRouter)
app.use("/api/dictionary", transactionsRouter)

if (process.env.NODE_ENV === "production") {
  const frontendDirectory = path.resolve(__dirname, "../../frontend/dist")
  app.use(express.static(frontendDirectory))
  app.get("/{*path}", (_req: Request, res: Response) => {
    res.sendFile(path.join(frontendDirectory, "index.html"))
  })
}

// Listeners
async function startServer() {
  await mongoose.connect(mongoDB)
  await validateTransactionStorage(pool)
  app.listen(1234, () => {
    console.log(`Server running on port: ${port}`);
  });
}

startServer().catch((error: unknown) => {
  console.error("Failed to initialize database storage:", error)
  process.exitCode = 1
});