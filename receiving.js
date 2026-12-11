(function () {
  function nextReceiptNo(db) {
    var number = 'BM-' + String(Date.now()).slice(-8);
    while ((db.receipts || []).some(function (receipt) {
      return receipt.receiptNo === number;
    })) {
      number = 'BM-' + String(Number(number.slice(3)) + 1).padStart(8, '0');
    }
    return number;
  }

  function getQcRemaining(db, qcRecord) {
    var receivedByGr = (db.receiptItems || []).reduce(function (sum, item) {
      return item.qcId === qcRecord.id ? sum + Number(item.qty || 0) : sum;
    }, 0);
    return Math.max(0, Number(qcRecord.passedQty || 0) - receivedByGr);
  }

  function renderOptions() {
    var db = window.WMS.getDb();
    var select = document.getElementById('receivingQc');
    if (!db || !select) return;
    var selected = select.value;
    select.innerHTML = '';
    var placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = 'Pilih hasil QC yang lolos';
    select.appendChild(placeholder);
    (db.qc || []).forEach(function (record) {
      var remaining = getQcRemaining(db, record);
      if (remaining <= 0) return;
      var material = window.WMS.getMaterialById(db.materials, record.materialId);
      var option = document.createElement('option');
      option.value = record.id;
      option.textContent = (record.purchaseOrder || record.deliveryNote || record.id) + ' — ' +
        (material ? material.name : 'Material tidak ditemukan') + ' — Passed tersisa ' +
        window.WMS.formatQty(remaining);
      select.appendChild(option);
    });
    if (Array.prototype.some.call(select.options, function (option) { return option.value === selected; })) {
      select.value = selected;
    }
    updateSelectedQc();

    var dateInput = document.getElementById('receivingDate');
    if (dateInput && !dateInput.value) dateInput.value = window.WMS.todayLocalDate();
  }

  function updateSelectedQc() {
    var db = window.WMS.getDb();
    var qcId = document.getElementById('receivingQc').value;
    var qcRecord = (db.qc || []).find(function (record) { return record.id === qcId; });
    var material = qcRecord && window.WMS.getMaterialById(db.materials, qcRecord.materialId);
    var remaining = qcRecord ? getQcRemaining(db, qcRecord) : 0;
    document.getElementById('receivingMaterialName').value = material ? material.name : '';
    document.getElementById('receivingSupplier').value = qcRecord ? qcRecord.supplier || '' : '';
    document.getElementById('receivingPassedRemaining').value = qcRecord
      ? window.WMS.formatQty(remaining)
      : '';
    document.getElementById('receivingUom').value = material ? material.uom : '';
    var qtyInput = document.getElementById('receivingQty');
    qtyInput.max = remaining > 0 ? String(remaining) : '';
    if (!qcRecord) qtyInput.value = '';
  }

  function renderTable() {
    var db = window.WMS.getDb();
    var body = document.getElementById('receivingTableBody');
    if (!db || !body) return;
    body.innerHTML = '';
    (db.receipts || []).slice().sort(function (a, b) {
      return new Date(b.date || b.createdAt) - new Date(a.date || a.createdAt);
    }).forEach(function (receipt) {
      var material = window.WMS.getMaterialById(db.materials, receipt.materialId);
      var supplier = receipt.supplier || (window.WMS.getSupplierById(db.suppliers, receipt.supplierId) || {}).name || '—';
      var qcRecord = (db.qc || []).find(function (item) { return item.id === receipt.qcId; });
      var row = document.createElement('tr');
      [
        window.WMS.formatDate(receipt.date || receipt.createdAt),
        receipt.receiptNo || '—',
        material ? material.name : 'Bahan dihapus',
        window.WMS.formatQty(receipt.qty) + ' ' + (material ? material.uom : ''),
        supplier,
        qcRecord ? (qcRecord.purchaseOrder || qcRecord.deliveryNote || qcRecord.id) : 'Legacy',
        window.WMS.formatMoney(receipt.unitCost)
      ].forEach(function (value) {
        var cell = document.createElement('td');
        cell.textContent = value;
        row.appendChild(cell);
      });
      body.appendChild(row);
    });
  }

  function bindForm() {
    var form = document.getElementById('receivingForm');
    if (!form) return;

    document.getElementById('receivingQc').addEventListener('change', updateSelectedQc);
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      var db = window.WMS.getDb();
      var qcId = document.getElementById('receivingQc').value;
      var qcRecord = (db.qc || []).find(function (record) { return record.id === qcId; });
      var material = qcRecord && window.WMS.getMaterialById(db.materials, qcRecord.materialId);
      var remaining = qcRecord ? getQcRemaining(db, qcRecord) : 0;
      var qty = Number(document.getElementById('receivingQty').value);
      var unitCost = Number(document.getElementById('receivingCost').value || 0);
      var date = document.getElementById('receivingDate').value;
      var receiptNo = document.getElementById('receivingNo').value.trim() || nextReceiptNo(db);
      var lotNo = document.getElementById('receivingLot').value.trim();
      var notes = document.getElementById('receivingNotes').value.trim();

      if (!qcRecord || !material || !Number.isFinite(qty) || qty <= 0 ||
          qty > remaining + 0.000001 || !Number.isFinite(unitCost) || unitCost < 0 || !date) {
        window.WMS.notify('Pilih QC dan masukkan qty tidak melebihi jumlah passed yang belum diterima.', 'error');
        return;
      }
      if ((db.receipts || []).some(function (receipt) { return receipt.receiptNo === receiptNo; })) {
        window.WMS.notify('Nomor transaksi sudah digunakan.', 'error');
        return;
      }

      var timestamp = window.WMS.timestampForDate(date);
      var receipt = {
        id: window.WMS.makeId('rcpt'),
        receiptNo: receiptNo,
        supplier: qcRecord.supplier || '',
        materialId: material.id,
        qcId: qcRecord.id,
        qty: qty,
        unitCost: unitCost,
        lotNo: lotNo,
        notes: notes,
        date: timestamp
      };
      db.receipts.unshift(receipt);
      db.receiptItems.unshift({
        id: window.WMS.makeId('ri'),
        receiptId: receipt.id,
        qcId: qcRecord.id,
        materialId: material.id,
        qty: qty,
        unitCost: unitCost,
        lotNo: lotNo
      });
      window.WMS.recordMovement(
        db,
        'RECEIVED',
        material.id,
        null,
        qty,
        receipt.receiptNo,
        'Diterima setelah QC; menunggu Putaway',
        timestamp
      );
      window.WMS.addActivity(db, 'Goods Receipt', material.name + ' +' +
        window.WMS.formatQty(qty) + ' ' + material.uom + ' dari QC ' +
        (qcRecord.purchaseOrder || qcRecord.deliveryNote || qcRecord.id));
      window.WMS.app.commitDb(db, 'Goods Receipt berhasil disimpan. Stok tersedia belum bertambah sampai Putaway.', function () {
        form.reset();
        document.getElementById('receivingCost').value = '0';
        document.getElementById('receivingDate').value = window.WMS.todayLocalDate();
        renderOptions();
        renderTable();
      });
    });
  }

  window.WMS.receivingModule = {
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
