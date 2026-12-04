(() => {
  "use strict";

  const STORAGE_KEY = "shopping-list-items-v1";

  const INITIAL_ITEMS = [
    { id: "init-1", name: "Detersivo piatti", purchased: false },
    { id: "init-2", name: "Sale lavastoviglie", purchased: false }
  ];

  const addForm = document.getElementById("add-form");
  const itemInput = document.getElementById("item-input");
  const emptyState = document.getElementById("empty-state");
  const statusSummary = document.getElementById("status-summary");
  const toBuySection = document.getElementById("to-buy-section");
  const toBuyList = document.getElementById("to-buy-list");
  const toBuyCount = document.getElementById("to-buy-count");
  const purchasedSection = document.getElementById("purchased-section");
  const purchasedList = document.getElementById("purchased-list");
  const purchasedCount = document.getElementById("purchased-count");

  function createId() {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
    return `item-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
  }

  function saveItems(items) {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
    } catch (error) {
      console.error("Unable to save shopping list to localStorage:", error);
    }
  }

  function loadItems() {
    let raw = null;
    try {
      raw = window.localStorage.getItem(STORAGE_KEY);
    } catch (error) {
      console.error("Unable to read shopping list from localStorage:", error);
      return INITIAL_ITEMS.map((item) => ({ ...item }));
    }

    if (raw === null) {
      const defaults = INITIAL_ITEMS.map((item) => ({ ...item }));
      saveItems(defaults);
      return defaults;
    }

    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed
          .filter((entry) => entry && typeof entry.name === "string")
          .map((entry) => ({
            id: typeof entry.id === "string" && entry.id ? entry.id : createId(),
            name: entry.name,
            purchased: Boolean(entry.purchased)
          }));
      }
    } catch (error) {
      console.error("Saved shopping list could not be parsed; starting fresh:", error);
    }

    const defaults = INITIAL_ITEMS.map((item) => ({ ...item }));
    saveItems(defaults);
    return defaults;
  }

  let items = loadItems();

  function createItemElement(item) {
    const li = document.createElement("li");
    li.className = item.purchased ? "item-row is-purchased" : "item-row";
    li.dataset.id = item.id;

    const label = document.createElement("label");
    label.className = "item-label";

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.className = "item-checkbox";
    checkbox.checked = item.purchased;
    checkbox.setAttribute(
      "aria-label",
      item.purchased
        ? `Move "${item.name}" back to to-buy list`
        : `Mark "${item.name}" as purchased`
    );
    checkbox.addEventListener("change", () => {
      toggleItem(item.id, checkbox.checked);
    });

    const nameSpan = document.createElement("span");
    nameSpan.className = "item-name";
    nameSpan.textContent = item.name;

    label.appendChild(checkbox);
    label.appendChild(nameSpan);

    const deleteButton = document.createElement("button");
    deleteButton.type = "button";
    deleteButton.className = "delete-button";
    deleteButton.textContent = "Delete";
    deleteButton.setAttribute("aria-label", `Delete "${item.name}"`);
    deleteButton.addEventListener("click", () => {
      deleteItem(item.id);
    });

    li.appendChild(label);
    li.appendChild(deleteButton);
    return li;
  }

  function render() {
    const toBuyItems = items.filter((item) => !item.purchased);
    const purchasedItems = items.filter((item) => item.purchased);

    toBuyList.replaceChildren(...toBuyItems.map(createItemElement));
    purchasedList.replaceChildren(...purchasedItems.map(createItemElement));

    toBuyCount.textContent = String(toBuyItems.length);
    purchasedCount.textContent = String(purchasedItems.length);

    if (items.length === 0) {
      emptyState.hidden = false;
      toBuySection.hidden = true;
      purchasedSection.hidden = true;
      statusSummary.textContent = "Empty list";
      return;
    }

    emptyState.hidden = true;
    toBuySection.hidden = toBuyItems.length === 0;
    purchasedSection.hidden = purchasedItems.length === 0;

    if (toBuyItems.length === 0) {
      statusSummary.textContent = "All purchased";
    } else {
      statusSummary.textContent = `${toBuyItems.length} to buy`;
    }
  }

  function addItem(rawValue) {
    const trimmed = rawValue.trim();
    if (!trimmed) {
      itemInput.value = "";
      return;
    }

    items.push({
      id: createId(),
      name: trimmed,
      purchased: false
    });
    saveItems(items);
    render();
    itemInput.value = "";
  }

  function toggleItem(id, purchased) {
    const target = items.find((item) => item.id === id);
    if (!target) {
      return;
    }
    target.purchased = purchased;
    saveItems(items);
    render();
  }

  function deleteItem(id) {
    items = items.filter((item) => item.id !== id);
    saveItems(items);
    render();
  }

  itemInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      addItem(itemInput.value);
    }
  });

  addForm.addEventListener("submit", (event) => {
    event.preventDefault();
    addItem(itemInput.value);
  });

  render();
})();
