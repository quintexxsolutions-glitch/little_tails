import { NextResponse, NextRequest } from 'next/server';
import prisma from '@/lib/prisma';
import { getSession, hashPassword } from '@/lib/auth';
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
    // Excel serial number format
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

function parseExcelInt(val: any, defaultValue = 0): number {
  if (val === undefined || val === null) return defaultValue;
  if (typeof val === 'number') return Math.round(val);
  const parsed = parseInt(val, 10);
  return isNaN(parsed) ? defaultValue : parsed;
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

    // 3. Load Sheets (Graceful empty handling)
    const usersSheet = workbook.Sheets['Users'];
    const petsSheet = workbook.Sheets['Pets'];
    const medicinesSheet = workbook.Sheets['Medicines'];

    const usersData = usersSheet ? XLSX.utils.sheet_to_json(usersSheet) : [];
    const petsData = petsSheet ? XLSX.utils.sheet_to_json(petsSheet) : [];
    const medicinesData = medicinesSheet ? XLSX.utils.sheet_to_json(medicinesSheet) : [];

    // 4. Pre-Validation phase
    const errors: ValidationError[] = [];

    // Fetch existing user data for mapping verification
    const existingUsers = await prisma.user.findMany({
      select: { id: true, phone: true }
    });
    const existingUserIds = new Set(existingUsers.map(u => u.id));

    // Keep track of user IDs/phones that will exist after import (Excel + DB)
    const excelUserIds = new Set<string>();
    
    usersData.forEach((row: any, idx: number) => {
      const rowNum = idx + 2; // Excel row numbering (1-based + 1 for header)
      const firstName = getFieldValue(row, ['firstName', 'firstname', 'first_name']);
      const lastName = getFieldValue(row, ['lastName', 'lastname', 'last_name']);
      const phone = getFieldValue(row, ['phone', 'phone_number', 'phoneNo', 'phoneno']);
      const role = getFieldValue(row, ['role']);
      const id = getFieldValue(row, ['id']);

      if (!firstName) errors.push({ sheet: 'Users', row: rowNum, message: 'First Name is required' });
      if (!lastName) errors.push({ sheet: 'Users', row: rowNum, message: 'Last Name is required' });
      if (!phone) errors.push({ sheet: 'Users', row: rowNum, message: 'Phone number is required' });
      if (role && role !== 'USER' && role !== 'ADMIN') {
        errors.push({ sheet: 'Users', row: rowNum, message: 'Role must be USER or ADMIN' });
      }

      if (id) excelUserIds.add(String(id));
    });

    petsData.forEach((row: any, idx: number) => {
      const rowNum = idx + 2;
      const name = getFieldValue(row, ['name', 'petName', 'pet_name']);
      const species = getFieldValue(row, ['species']);
      const breed = getFieldValue(row, ['breed']);
      const gender = getFieldValue(row, ['gender']);
      const ownerId = getFieldValue(row, ['ownerId', 'owner_id', 'userId', 'user_id']);

      if (!name) errors.push({ sheet: 'Pets', row: rowNum, message: 'Pet Name is required' });
      if (!species) errors.push({ sheet: 'Pets', row: rowNum, message: 'Species is required' });
      if (!breed) errors.push({ sheet: 'Pets', row: rowNum, message: 'Breed is required' });
      if (!gender || (String(gender).toUpperCase() !== 'MALE' && String(gender).toUpperCase() !== 'FEMALE')) {
        errors.push({ sheet: 'Pets', row: rowNum, message: 'Gender must be MALE or FEMALE' });
      }
      if (!ownerId) {
        errors.push({ sheet: 'Pets', row: rowNum, message: 'Owner ID is required' });
      } else {
        const ownerIdStr = String(ownerId);
        const ownerExists = existingUserIds.has(ownerIdStr) || excelUserIds.has(ownerIdStr);
        if (!ownerExists) {
          errors.push({
            sheet: 'Pets',
            row: rowNum,
            message: `Owner ID "${ownerIdStr}" does not match any user in the database or the Users sheet`
          });
        }
      }
    });

    medicinesData.forEach((row: any, idx: number) => {
      const rowNum = idx + 2;
      const name = getFieldValue(row, ['name', 'medicineName', 'medicine_name']);
      const category = getFieldValue(row, ['category']);
      const unit = getFieldValue(row, ['unit']);
      const price = parseExcelFloat(getFieldValue(row, ['price']), -1);

      if (!name) errors.push({ sheet: 'Medicines', row: rowNum, message: 'Medicine Name is required' });
      if (!category) errors.push({ sheet: 'Medicines', row: rowNum, message: 'Category is required' });
      if (!unit) errors.push({ sheet: 'Medicines', row: rowNum, message: 'Unit is required' });
      if (price < 0) errors.push({ sheet: 'Medicines', row: rowNum, message: 'Price must be a positive number' });
    });

    // 5. If validation fails, return errors (Safety rollback: do not write to DB)
    const totalProcessed = usersData.length + petsData.length + medicinesData.length;
    if (errors.length > 0) {
      return NextResponse.json({
        success: false,
        message: 'Import aborted due to data validation errors.',
        errors,
        stats: {
          processed: totalProcessed,
          added: 0,
          updated: 0,
          failed: errors.length
        }
      }, { status: 400 });
    }

    // 6. DB Transaction (Safe rollback on database exceptions)
    let added = 0;
    let updated = 0;

    await prisma.$transaction(async (tx) => {
      const userMapping: Record<string, string> = {};

      // 6.1 Users Import
      for (const row of usersData) {
        const excelId = getFieldValue(row, ['id']);
        const email = getFieldValue(row, ['email', 'email_address']) || null;
        const phone = String(getFieldValue(row, ['phone', 'phone_number', 'phoneNo', 'phoneno'])).trim();
        const firstName = String(getFieldValue(row, ['firstName', 'firstname', 'first_name'])).trim();
        const lastName = String(getFieldValue(row, ['lastName', 'lastname', 'last_name'])).trim();
        const rawRole = getFieldValue(row, ['role']) || 'USER';
        const role = (String(rawRole).toUpperCase() === 'ADMIN' ? 'ADMIN' : 'USER') as 'ADMIN' | 'USER';
        const avatar = getFieldValue(row, ['avatar']) || null;
        const isActive = parseExcelBoolean(getFieldValue(row, ['isActive', 'is_active']), true);
        const emailVerified = parseExcelBoolean(getFieldValue(row, ['emailVerified', 'email_verified']), false);
        const createdAt = parseExcelDate(getFieldValue(row, ['createdAt', 'created_at'])) || new Date();
        const updatedAt = parseExcelDate(getFieldValue(row, ['updatedAt', 'updated_at'])) || new Date();

        const rawPassword = getFieldValue(row, ['password']);
        let passwordHash = '';
        if (rawPassword && (String(rawPassword).startsWith('$2a$') || String(rawPassword).startsWith('$2b$'))) {
          passwordHash = String(rawPassword);
        } else if (rawPassword) {
          passwordHash = await hashPassword(String(rawPassword));
        } else {
          passwordHash = await hashPassword('Temp123!');
        }

        // Match existing user
        let existingUser = null;
        if (excelId) {
          existingUser = await tx.user.findUnique({ where: { id: String(excelId) } });
        }
        if (!existingUser && phone) {
          existingUser = await tx.user.findUnique({ where: { phone } });
        }
        if (!existingUser && email) {
          existingUser = await tx.user.findUnique({ where: { email } });
        }

        if (existingUser) {
          const updatedUser = await tx.user.update({
            where: { id: existingUser.id },
            data: {
              email,
              password: rawPassword ? passwordHash : existingUser.password,
              firstName,
              lastName,
              phone,
              role,
              avatar,
              isActive,
              emailVerified,
              createdAt,
              updatedAt
            }
          });
          userMapping[String(excelId || existingUser.id)] = updatedUser.id;
          updated++;
        } else {
          const newUser = await tx.user.create({
            data: {
              id: excelId ? String(excelId) : undefined,
              email,
              password: passwordHash,
              firstName,
              lastName,
              phone,
              role,
              avatar,
              isActive,
              emailVerified,
              createdAt,
              updatedAt
            }
          });
          userMapping[String(excelId || newUser.id)] = newUser.id;
          added++;
        }
      }

      // 6.2 Pets Import
      for (const row of petsData) {
        const excelId = getFieldValue(row, ['id']);
        const registrationNo = getFieldValue(row, ['registrationNo', 'registration_no', 'regNo', 'reg_no']);
        const name = String(getFieldValue(row, ['name', 'petName', 'pet_name'])).trim();
        const species = String(getFieldValue(row, ['species'])).trim();
        const breed = String(getFieldValue(row, ['breed'])).trim();
        const age = parseExcelInt(getFieldValue(row, ['age']), 0);
        const weight = getFieldValue(row, ['weight']) !== null ? parseExcelFloat(getFieldValue(row, ['weight']), null as any) : null;
        const rawGender = getFieldValue(row, ['gender']) || 'MALE';
        const gender = (String(rawGender).toUpperCase() === 'FEMALE' ? 'FEMALE' : 'MALE') as 'FEMALE' | 'MALE';
        const color = getFieldValue(row, ['color']) || null;
        const microchipId = getFieldValue(row, ['microchipId', 'microchip_id']) || null;
        const avatar = getFieldValue(row, ['avatar']) || null;
        const allergies = getFieldValue(row, ['allergies']) || null;
        const complications = getFieldValue(row, ['complications']) || null;
        const isActive = parseExcelBoolean(getFieldValue(row, ['isActive', 'is_active']), true);
        const createdAt = parseExcelDate(getFieldValue(row, ['createdAt', 'created_at'])) || new Date();
        const updatedAt = parseExcelDate(getFieldValue(row, ['updatedAt', 'updated_at'])) || new Date();
        const excelOwnerId = String(getFieldValue(row, ['ownerId', 'owner_id', 'userId', 'user_id']));

        // Map ownerId
        const dbOwnerId = userMapping[excelOwnerId] || excelOwnerId;

        // Match existing pet
        let existingPet = null;
        if (excelId) {
          existingPet = await tx.pet.findUnique({ where: { id: String(excelId) } });
        }
        if (!existingPet && registrationNo) {
          existingPet = await tx.pet.findUnique({ where: { registrationNo: String(registrationNo) } });
        }

        if (existingPet) {
          await tx.pet.update({
            where: { id: existingPet.id },
            data: {
              registrationNo: registrationNo ? String(registrationNo) : existingPet.registrationNo,
              name,
              species,
              breed,
              age,
              weight,
              gender,
              color,
              microchipId,
              avatar,
              allergies,
              complications,
              isActive,
              createdAt,
              updatedAt,
              ownerId: dbOwnerId
            }
          });
          updated++;
        } else {
          await tx.pet.create({
            data: {
              id: excelId ? String(excelId) : undefined,
              registrationNo: registrationNo ? String(registrationNo) : undefined,
              name,
              species,
              breed,
              age,
              weight,
              gender,
              color,
              microchipId,
              avatar,
              allergies,
              complications,
              isActive,
              createdAt,
              updatedAt,
              ownerId: dbOwnerId
            }
          });
          added++;
        }
      }

      // 6.3 Medicines Import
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

        if (existingMed) {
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
        } else {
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

    // 7. Success response
    return NextResponse.json({
      success: true,
      message: 'All data imported successfully!',
      stats: {
        processed: totalProcessed,
        added,
        updated,
        failed: 0
      }
    }, { status: 200 });

  } catch (error: any) {
    console.error('Import Backup Error:', error);
    return NextResponse.json({
      success: false,
      message: 'Database import failed. Transaction rolled back.',
      error: error.message || String(error)
    }, { status: 500 });
  }
}
