const fs = require("node:fs");
const path = require("node:path");
const { createSeedData, ensureDataShape } = require("./domain");

const DATA_DIR = path.join(__dirname, "..", "data");
const DATA_FILE = path.join(DATA_DIR, "store.json");

function ensureStore(file = DATA_FILE) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (!fs.existsSync(file)) {
      fs.writeFileSync(file, JSON.stringify(createSeedData(), null, 2));
    }
  } catch (err) {
    console.warn("Could not ensure store file (read-only filesystem?):", err.message);
  }
}

function load(file = DATA_FILE) {
  ensureStore(file);
  try {
    return ensureDataShape(JSON.parse(fs.readFileSync(file, "utf8")));
  } catch (err) {
    console.warn("Could not read store file, falling back to seed data:", err.message);
    return ensureDataShape(createSeedData());
  }
}

function save(data, file = DATA_FILE) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data, null, 2));
  } catch (err) {
    throw new Error(`Failed to save store: ${err.message}`);
  }
}

function reset(file = DATA_FILE) {
  const data = createSeedData();
  save(data, file);
  return data;
}

module.exports = { DATA_FILE, ensureStore, load, save, reset };
