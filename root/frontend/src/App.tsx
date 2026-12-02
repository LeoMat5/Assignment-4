import './App.css'
import DataBaseSelector from './components/DataBaseSelector'


function App() {
  return (
    <main className="app-shell">
      <header className="app-header">
        <h1>Assignment 4: Sales transactions</h1>
        <p>Search and edit sales transactions in MongoDB or PostgreSQL.</p>
        <p>1. Create a program that uses a NoSQL and an SQL database.</p>
        <p>2. Add the attached CSV file as data to your databases so that 1/3 exists in the NoSQL database, 1/3 exists in the SQL database and 1/3 exists in both.</p>
        <p>3. Implement a front where a user can search for all data that exists in the databases and individually each database.</p>
        <p>4. Allow the user to modify the data and implement a replication protocol in your system.</p>
      </header>
      <DataBaseSelector />
    </main>
  )
}

export default App