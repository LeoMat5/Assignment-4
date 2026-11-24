import { Pool } from "pg"
import "dotenv/config"

const pool = new Pool({
    host: "localhost",
    port: 5433,
    database: "postgres",
    user: process.env.PGUSER,
    password: process.env.PGPASS
})

export default pool