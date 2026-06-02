import { NextResponse, NextRequest } from 'next/server';
import prisma from '@/lib/prisma';
import { getSession } from '@/lib/auth';
import * as XLSX from 'xlsx';

// Helper to resolve case-insensitive fields in row object
function getFieldValue(row: any, keys: string[]): any {
  for (const key of keys) {
    if (row[key] !== undefined && row[key] !== null) {
      return row[key];
    }
    const lowerKey = key.toLowerCase();
    for (const rowKey in row) {
      if (rowKey.toLowerCase() === lowerKey) {
        return row[rowKey];
      }
    }
  }
  return null;
}

// Robust Excel field parsers
function parseExcelDate(val: any): Date | null {
  if (!val) return null;
  if (val instanceof Date) return val;
  if (typeof val === 'number') {
    const date = new Date(Math.round((val - 25569) * 86400 * 1000));
    return isNaN(date.getTime()) ? null : date;
  }
  const parsed = new Date(val);
  return isNaN(parsed.getTime()) ? null : parsed;
}

function parseExcelBoolean(val: any, defaultValue = false): boolean {
  if (val === undefined || val === null) return defaultValue;
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number') return val !== 0;
  const str = String(val).trim().toLowerCase();
  return str === 'true' || str === '1' || str === 'yes' || str === 'y';
}

function parseExcelFloat(val: any, defaultValue = 0): number {
  if (val === undefined || val === null) return defaultValue;
  if (typeof val === 'number') return val;
  const parsed = parseFloat(val);
  return isNaN(parsed) ? defaultValue : parsed;
}

interface ValidationError {
  sheet: string;
  row: number;
  message: string;
}

export async function POST(request: NextRequest) {
  try {
    // 1. Authenticate and check Admin role
    const session = await getSession();
    if (!session || session.role !== 'ADMIN') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
    }

    // 2. Parse Multipart Form Data
    const formData = await request.formData();
    const file = formData.get('file') as File | null;
    if (!file) {
      return NextResponse.json({ error: 'No file uploaded' }, { status: 400 });
    }

    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    const workbook = XLSX.read(buffer, { type: 'buffer', cellDates: true });

    // 3. Load Medicines sheet (fallback to the first sheet if "Medicines" is not found)
    let sheetName = 'Medicines';
    let sheet = workbook.Sheets[sheetName];
    if (!sheet && workbook.SheetNames.length > 0) {
      sheetName = workbook.SheetNames[0];
      sheet = workbook.Sheets[sheetName];
    }
    const medicinesData = sheet ? XLSX.utils.sheet_to_json(sheet) : [];

    // 4. Pre-Validation phase
    const errors: ValidationError[] = [];

    medicinesData.forEach((row: any, idx: number) => {
      const rowNum = idx + 2;
      const name = getFieldValue(row, ['name', 'medicineName', 'medicine_name']);
      const category = getFieldValue(row, ['category']);
      const unit = getFieldValue(row, ['unit']);
      const price = parseExcelFloat(getFieldValue(row, ['price']), -1);

      if (!name) errors.push({ sheet: sheetName, row: rowNum, message: 'Medicine Name is required' });
      if (!category) errors.push({ sheet: sheetName, row: rowNum, message: 'Category is required' });
      if (!unit) errors.push({ sheet: sheetName, row: rowNum, message: 'Unit is required' });
      if (price < 0) errors.push({ sheet: sheetName, row: rowNum, message: 'Price must be a positive number' });
    });

    const totalProcessed = medicinesData.length;
    if (errors.length > 0) {
      return NextResponse.json({
        success: false,
        message: 'Import aborted due to data validation errors.',
        errors,
        stats: {
          processed: totalProcessed,
          added: 0,
          updated: 0,
          skipped: 0,
          failed: errors.length
        }
      }, { status: 400 });
    }

    // 5. DB Transaction with skip detection
    let added = 0;
    let updated = 0;
    let skipped = 0;

    await prisma.$transaction(async (tx) => {
      for (const row of medicinesData) {
        const excelId = getFieldValue(row, ['id']);
        const name = String(getFieldValue(row, ['name', 'medicineName', 'medicine_name'])).trim();
        const category = String(getFieldValue(row, ['category'])).trim();
        const description = getFieldValue(row, ['description']) || null;
        const quantity = String(getFieldValue(row, ['quantity']) ?? '0');
        const unit = String(getFieldValue(row, ['unit'])).trim();
        const price = parseExcelFloat(getFieldValue(row, ['price']), 0);
        const expiryDate = parseExcelDate(getFieldValue(row, ['expiryDate', 'expiry_date'])) || null;
        const manufacturer = getFieldValue(row, ['manufacturer']) || null;
        const batchNumber = getFieldValue(row, ['batchNumber', 'batch_number']) || null;
        const minStock = String(getFieldValue(row, ['minStock', 'min_stock']) ?? '10');
        const isActive = parseExcelBoolean(getFieldValue(row, ['isActive', 'is_active']), true);
        const createdAt = parseExcelDate(getFieldValue(row, ['createdAt', 'created_at'])) || new Date();
        const updatedAt = parseExcelDate(getFieldValue(row, ['updatedAt', 'updated_at'])) || new Date();

        // Match existing medicine
        let existingMed = null;
        if (excelId) {
          existingMed = await tx.medicine.findUnique({ where: { id: String(excelId) } });
        }
        if (!existingMed) {
          // Fallback duplicate check: matching name, category, and batchNumber
          existingMed = await tx.medicine.findFirst({
            where: {
              name,
              category,
              batchNumber: batchNumber || null
            }
          });
        }

        if (existingMed) {
          // Compare fields for skip check
          const datesEqual = (d1: Date | null, d2: Date | null) => {
            if (!d1 && !d2) return true;
            if (!d1 || !d2) return false;
            return d1.getTime() === d2.getTime();
          };

          const medIsSame =
            existingMed.name === name &&
            existingMed.category === category &&
            existingMed.description === description &&
            existingMed.quantity === quantity &&
            existingMed.unit === unit &&
            existingMed.price === price &&
            datesEqual(existingMed.expiryDate, expiryDate) &&
            existingMed.manufacturer === manufacturer &&
            existingMed.batchNumber === batchNumber &&
            existingMed.minStock === minStock &&
            existingMed.isActive === isActive;

          if (medIsSame) {
            skipped++;
          } else {
            // Update
            await tx.medicine.update({
              where: { id: existingMed.id },
              data: {
                name,
                category,
                description,
                quantity,
                unit,
                price,
                expiryDate,
                manufacturer,
                batchNumber,
                minStock,
                isActive,
                createdAt,
                updatedAt
              }
            });
            updated++;
          }
        } else {
          // Create
          await tx.medicine.create({
            data: {
              id: excelId ? String(excelId) : undefined,
              name,
              category,
              description,
              quantity,
              unit,
              price,
              expiryDate,
              manufacturer,
              batchNumber,
              minStock,
              isActive,
              createdAt,
              updatedAt
            }
          });
          added++;
        }
      }
    });

    // 6. Success response
    return NextResponse.json({
      success: true,
      message: 'Medicine stock backup restored successfully!',
      stats: {
        processed: totalProcessed,
        added,
        updated,
        skipped,
        failed: 0
      }
    }, { status: 200 });

  } catch (error: any) {
    console.error('Import Medicine Stock Error:', error);
    return NextResponse.json({
      success: false,
      message: 'Database import failed. Transaction rolled back.',
      error: error.message || String(error)
    }, { status: 500 });
  }
}
