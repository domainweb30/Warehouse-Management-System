(function () {
  function getReceiptRemaining(db, receiptItem) {
    var placed = (db.putaways || []).reduce(function (sum, putaway) {
      return putaway.receiptItemId === receiptItem.id ? sum + Number(putaway.qty || 0) : sum;
    }, 0);
    return Math.max(0, Number(receiptItem.qty || 0) - placed);
  }

  function renderOptions() {
    var db = window.WMS.getDb();
    if (!db) return;
    var receiptSelect = document.getElementById('putawayReceiptItem');
    var locationSelect = document.getElementById('putawayLocation');
    if (!receiptSelect || !locationSelect) return;

    var selectedReceiptItem = receiptSelect.value;
    var selectedLocation = locationSelect.value;
    receiptSelect.innerHTML = '';
    locationSelect.innerHTML = '';
    var receiptPlaceholder = document.createElement('option');
    receiptPlaceholder.value = '';
    receiptPlaceholder.textContent = 'Pilih Goods Receipt';
    receiptSelect.appendChild(receiptPlaceholder);
    (db.receiptItems || []).forEach(function (item) {
      var remaining = getReceiptRemaining(db, item);
      if (!item.qcId || remaining <= 0) return;
      var material = window.WMS.getMaterialById(db.materials, item.materialId);
      var receipt = (db.receipts || []).find(function (record) { return record.id === item.receiptId; });
      var option = document.createElement('option');
      option.value = item.id;
      option.textContent = (receipt ? receipt.receiptNo : item.receiptId) + ' — ' +
        (material ? material.name : 'Material tidak ditemukan') + ' — sisa ' +
        window.WMS.formatQty(remaining);
      receiptSelect.appendChild(option);
    });

    var locationPlaceholder = document.createElement('option');
    locationPlaceholder.value = '';
    locationPlaceholder.textContent = 'Pilih lokasi';
    locationSelect.appendChild(locationPlaceholder);
    (db.locations || []).forEach(function (location) {
      var option = document.createElement('option');
      option.value = location.id;
      option.textContent = location.name + ' (' + location.zone + ')';
      locationSelect.appendChild(option);
    });
    if (Array.prototype.some.call(receiptSelect.options, function (option) { return option.value === selectedReceiptItem; })) {
      receiptSelect.value = selectedReceiptItem;
    }
    if ((db.locations || []).some(function (item) { return item.id === selectedLocation; })) {
      locationSelect.value = selectedLocation;
    }
    updateSelectedReceipt();
  }

  function updateSelectedReceipt() {
    var db = window.WMS.getDb();
    var itemId = document.getElementById('putawayReceiptItem').value;
    var receiptItem = (db.receiptItems || []).find(function (item) { return item.id === itemId; });
    var material = receiptItem && window.WMS.getMaterialById(db.materials, receiptItem.materialId);
    var remaining = receiptItem ? getReceiptRemaining(db, receiptItem) : 0;
    document.getElementById('putawayMaterialName').value = material ? material.name : '';
    document.getElementById('putawayRemaining').value = receiptItem
      ? window.WMS.formatQty(remaining)
      : '';
    var qtyInput = document.getElementById('putawayQty');
    qtyInput.max = remaining > 0 ? String(remaining) : '';
    if (!receiptItem) qtyInput.value = '';
  }

  function renderTable() {
    var db = window.WMS.getDb();
    if (!db) return;
    var tableBody = document.getElementById('putawayTableBody');
    if (!tableBody) return;
    tableBody.innerHTML = '';
    (db.putaways || []).slice(0, 10).forEach(function (record) {
      var material = window.WMS.getMaterialById(db.materials, record.materialId);
      var location = window.WMS.getLocationById(db.locations, record.locationId);
      var row = document.createElement('tr');
      [
        window.WMS.formatDate(record.createdAt),
        material ? material.name : '-',
        location ? location.name : '-',
        window.WMS.formatQty(record.qty || 0)
      ].forEach(function (value) {
        var cell = document.createElement('td');
        cell.textContent = value;
        row.appendChild(cell);
      });
      tableBody.appendChild(row);
    });
  }

  function bindForm() {
    var form = document.getElementById('putawayForm');
    if (!form) return;

    document.getElementById('putawayReceiptItem').addEventListener('change', updateSelectedReceipt);
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      var db = window.WMS.getDb();
      var receiptItemId = document.getElementById('putawayReceiptItem').value;
      var receiptItem = (db.receiptItems || []).find(function (item) { return item.id === receiptItemId; });
      var locationId = document.getElementById('putawayLocation').value;
      var qty = Number(document.getElementById('putawayQty').value || 0);
      var remarks = document.getElementById('putawayRemarks').value.trim();
      var remaining = receiptItem ? getReceiptRemaining(db, receiptItem) : 0;

      if (!receiptItem || !receiptItem.qcId || !locationId ||
          !Number.isFinite(qty) || qty <= 0 || qty > remaining + 0.000001) {
        window.WMS.notify('Pilih Goods Receipt dan lokasi, lalu masukkan qty tidak melebihi sisa putaway.', 'error');
        return;
      }

      var material = window.WMS.getMaterialById(db.materials, receiptItem.materialId);
      var receipt = (db.receipts || []).find(function (record) { return record.id === receiptItem.receiptId; });
      if (!material || !receipt) {
        window.WMS.notify('Data Goods Receipt tidak lengkap; putaway dibatalkan.', 'error');
        return;
      }
      var timestamp = new Date().toISOString();
      db.putaways.unshift({
        id: window.WMS.makeId('pa'),
        receiptItemId: receiptItem.id,
        receiptId: receipt.id,
        qcId: receiptItem.qcId,
        receiptNo: receipt.receiptNo,
        materialId: receiptItem.materialId,
        locationId: locationId,
        qty: qty,
        lotNo: receiptItem.lotNo || receipt.lotNo || '',
        remarks: remarks,
        createdAt: timestamp,
        createdBy: window.WMS.currentUserId || null
      });

      var existingStock = (db.stock || []).find(function (row) {
        return row.materialId === receiptItem.materialId && row.locationId === locationId;
      });
      if (existingStock) {
        existingStock.qty = Number(existingStock.qty || 0) + qty;
        existingStock.lastUpdated = timestamp;
        existingStock.status = window.WMS.setStockStatus(
          existingStock.qty,
          material.reorderLevel,
          material.maxStock
        );
        if (receiptItem.lotNo) existingStock.lotNo = receiptItem.lotNo;
      } else {
        db.stock.push({
          id: window.WMS.makeId('stock'),
          materialId: receiptItem.materialId,
          locationId: locationId,
          qty: qty,
          lotNo: receiptItem.lotNo || receipt.lotNo || 'GR-' + receipt.receiptNo,
          lastUpdated: timestamp,
          status: window.WMS.setStockStatus(qty, material.reorderLevel, material.maxStock)
        });
      }

      window.WMS.recordMovement(
        db,
        'Putaway',
        receiptItem.materialId,
        locationId,
        qty,
        receipt.receiptNo,
        remarks || 'Putaway dari Goods Receipt'
      );
      window.WMS.addActivity(db, 'Putaway', material.name + ' +' +
        window.WMS.formatQty(qty) + ' ' + material.uom + ' ke ' +
        (window.WMS.getLocationById(db.locations, locationId) || {}).name);
      window.WMS.app.commitDb(db, 'Putaway selesai. Stok tersedia telah diperbarui.', function () {
        form.reset();
        renderOptions();
        renderTable();
      });
    });
  }

  window.WMS.putawayModule = {
    init: function () {
      renderOptions();
      renderTable();
      bindForm();
    },
    render: function () {
      renderOptions();
      renderTable();
    }
  };
})();
