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

function datesEqual(d1: any, d2: any): boolean {
  if (!d1 && !d2) return true;
  if (!d1 || !d2) return false;
  return new Date(d1).getTime() === new Date(d2).getTime();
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
    const vaxSheet = workbook.Sheets['Vaccination History'];
    const treatmentSheet = workbook.Sheets['Treatment History'];
    const medicalSheet = workbook.Sheets['Medical History'];
    const followUpSheet = workbook.Sheets['Follow-up Records'];

    const usersData = usersSheet ? XLSX.utils.sheet_to_json(usersSheet) : [];
    const petsData = petsSheet ? XLSX.utils.sheet_to_json(petsSheet) : [];
    const vaxData = vaxSheet ? XLSX.utils.sheet_to_json(vaxSheet) : [];
    const treatmentData = treatmentSheet ? XLSX.utils.sheet_to_json(treatmentSheet) : [];
    const medicalData = medicalSheet ? XLSX.utils.sheet_to_json(medicalSheet) : [];
    const followUpData = followUpSheet ? XLSX.utils.sheet_to_json(followUpSheet) : [];

    // 3.1 Merge Medical History Sheets by ID
    // Key format: id or a composite key of: petId-visitDate-diagnosis (if ID is missing)
    const mergedMedicalMap = new Map<string, any>();
    
    const extractMedicalRow = (row: any) => {
      const id = getFieldValue(row, ['id']);
      const petId = getFieldValue(row, ['petId', 'pet_id']);
      const visitDate = parseExcelDate(getFieldValue(row, ['visitDate', 'visit_date']));
      const diagnosis = getFieldValue(row, ['diagnosis']);
      const treatment = getFieldValue(row, ['treatment']);
      const patientHistory = getFieldValue(row, ['patientHistory', 'patient_history']);
      const prescription = getFieldValue(row, ['prescription']);
      const veterinarian = getFieldValue(row, ['veterinarian']);
      const followUpDate = parseExcelDate(getFieldValue(row, ['followUpDate', 'follow_up_date']));
      const notes = getFieldValue(row, ['notes']);
      const createdAt = parseExcelDate(getFieldValue(row, ['createdAt', 'created_at']));
      const updatedAt = parseExcelDate(getFieldValue(row, ['updatedAt', 'updated_at']));

      return {
        id: id ? String(id) : null,
        petId: petId ? String(petId) : null,
        visitDate,
        diagnosis: diagnosis ? String(diagnosis) : null,
        treatment: treatment ? String(treatment) : null,
        patientHistory: patientHistory ? String(patientHistory) : null,
        prescription: prescription ? String(prescription) : null,
        veterinarian: veterinarian ? String(veterinarian) : null,
        followUpDate,
        notes: notes ? String(notes) : null,
        createdAt,
        updatedAt
      };
    };

    const addOrMergeMedical = (row: any, sheetName: string, rowIdx: number) => {
      const record = extractMedicalRow(row);
      // Generate a map key
      let key = record.id;
      if (!key && record.petId && record.visitDate) {
        key = `${record.petId}-${record.visitDate.toISOString()}-${record.diagnosis || record.treatment || ''}`;
      }
      if (!key) return;

      if (mergedMedicalMap.has(key)) {
        const existing = mergedMedicalMap.get(key);
        // Merge field values if they are empty in existing but present in new
        mergedMedicalMap.set(key, {
          ...existing,
          patientHistory: record.patientHistory || existing.patientHistory,
          diagnosis: record.diagnosis || existing.diagnosis,
          treatment: record.treatment || existing.treatment,
          prescription: record.prescription || existing.prescription,
          veterinarian: record.veterinarian || existing.veterinarian,
          visitDate: record.visitDate || existing.visitDate,
          followUpDate: record.followUpDate || existing.followUpDate,
          notes: record.notes || existing.notes,
          createdAt: record.createdAt || existing.createdAt,
          updatedAt: record.updatedAt || existing.updatedAt,
          petId: record.petId || existing.petId
        });
      } else {
        mergedMedicalMap.set(key, { ...record, _sheet: sheetName, _row: rowIdx });
      }
    };

    treatmentData.forEach((row: any, idx: number) => addOrMergeMedical(row, 'Treatment History', idx + 2));
    medicalData.forEach((row: any, idx: number) => addOrMergeMedical(row, 'Medical History', idx + 2));
    followUpData.forEach((row: any, idx: number) => addOrMergeMedical(row, 'Follow-up Records', idx + 2));

    const mergedMedicalRecords = Array.from(mergedMedicalMap.values());

    // 4. Pre-Validation phase
    const errors: ValidationError[] = [];

    // Fetch existing user/pet data to verify relationships
    const existingUsers = await prisma.user.findMany({ select: { id: true, phone: true, email: true } });
    const existingUserIds = new Set(existingUsers.map(u => u.id));

    const excelUserIds = new Set<string>();
    usersData.forEach((row: any, idx: number) => {
      const rowNum = idx + 2;
      const id = getFieldValue(row, ['id']);
      const firstName = getFieldValue(row, ['firstName', 'first_name']);
      const lastName = getFieldValue(row, ['lastName', 'last_name']);
      const phone = getFieldValue(row, ['phone', 'phone_number']);
      const role = getFieldValue(row, ['role']);

      if (!firstName) errors.push({ sheet: 'Users', row: rowNum, message: 'First Name is required' });
      if (!lastName) errors.push({ sheet: 'Users', row: rowNum, message: 'Last Name is required' });
      if (!phone) errors.push({ sheet: 'Users', row: rowNum, message: 'Phone number is required' });
      if (role && role !== 'USER' && role !== 'ADMIN') {
        errors.push({ sheet: 'Users', row: rowNum, message: 'Role must be USER or ADMIN' });
      }

      if (id) excelUserIds.add(String(id));
    });

    const excelPetIds = new Set<string>();
    petsData.forEach((row: any, idx: number) => {
      const rowNum = idx + 2;
      const id = getFieldValue(row, ['id']);
      const name = getFieldValue(row, ['name']);
      const species = getFieldValue(row, ['species']);
      const breed = getFieldValue(row, ['breed']);
      const gender = getFieldValue(row, ['gender']);
      const ownerId = getFieldValue(row, ['ownerId', 'owner_id']);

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
            message: `Owner ID "${ownerIdStr}" does not exist in the database or the Users sheet`
          });
        }
      }

      if (id) excelPetIds.add(String(id));
    });

    // Fetch existing pet database keys for mapping vaccinations & records
    const existingPets = await prisma.pet.findMany({ select: { id: true, registrationNo: true } });
    const existingPetIds = new Set(existingPets.map(p => p.id));

    // Validate Vaccinations
    vaxData.forEach((row: any, idx: number) => {
      const rowNum = idx + 2;
      const vaccineName = getFieldValue(row, ['vaccineName', 'vaccine_name']);
      const dateAdministered = parseExcelDate(getFieldValue(row, ['dateAdministered', 'date_administered']));
      const petId = getFieldValue(row, ['petId', 'pet_id']);

      if (!vaccineName) errors.push({ sheet: 'Vaccination History', row: rowNum, message: 'Vaccine Name is required' });
      if (!dateAdministered) errors.push({ sheet: 'Vaccination History', row: rowNum, message: 'Valid Date Administered is required' });
      if (!petId) {
        errors.push({ sheet: 'Vaccination History', row: rowNum, message: 'Pet ID is required' });
      } else {
        const petIdStr = String(petId);
        const petExists = existingPetIds.has(petIdStr) || excelPetIds.has(petIdStr);
        if (!petExists) {
          errors.push({
            sheet: 'Vaccination History',
            row: rowNum,
            message: `Pet ID "${petIdStr}" does not exist in the database or the Pets sheet`
          });
        }
      }
    });

    // Validate Medical Records (Merged from three sheets)
    mergedMedicalRecords.forEach((record: any) => {
      const rowNum = record._row;
      const sheet = record._sheet;
      const visitDate = record.visitDate;
      const petId = record.petId;
      const diagnosis = record.diagnosis;
      const treatment = record.treatment;

      if (!visitDate) errors.push({ sheet, row: rowNum, message: 'Valid Visit Date is required' });
      if (!diagnosis && !treatment) {
        errors.push({ sheet, row: rowNum, message: 'Either Diagnosis or Treatment is required for a medical record' });
      }
      if (!petId) {
        errors.push({ sheet, row: rowNum, message: 'Pet ID is required' });
      } else {
        const petIdStr = String(petId);
        const petExists = existingPetIds.has(petIdStr) || excelPetIds.has(petIdStr);
        if (!petExists) {
          errors.push({
            sheet,
            row: rowNum,
            message: `Pet ID "${petIdStr}" does not exist in the database or the Pets sheet`
          });
        }
      }
    });

    // 5. If validation fails, abort
    const totalProcessed = usersData.length + petsData.length + vaxData.length + mergedMedicalRecords.length;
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

    // 6. DB Transaction with safe rollback and skip detection
    let added = 0;
    let updated = 0;
    let skipped = 0;

    await prisma.$transaction(async (tx) => {
      const userMapping: Record<string, string> = {};
      const petMapping: Record<string, string> = {};

      // 6.1 Process Users
      for (const row of usersData) {
        const excelId = getFieldValue(row, ['id']);
        const email = getFieldValue(row, ['email', 'email_address']) || null;
        const phone = String(getFieldValue(row, ['phone', 'phone_number'])).trim();
        const firstName = String(getFieldValue(row, ['firstName', 'first_name'])).trim();
        const lastName = String(getFieldValue(row, ['lastName', 'last_name'])).trim();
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
          // Compare fields for skip check
          const passwordMatches = !rawPassword || existingUser.password === passwordHash;
          const userIsSame = 
            existingUser.email === email &&
            existingUser.firstName === firstName &&
            existingUser.lastName === lastName &&
            existingUser.phone === phone &&
            existingUser.role === role &&
            existingUser.avatar === avatar &&
            existingUser.isActive === isActive &&
            existingUser.emailVerified === emailVerified &&
            passwordMatches;

          if (userIsSame) {
            userMapping[String(excelId || existingUser.id)] = existingUser.id;
            skipped++;
          } else {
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
          }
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

      // 6.2 Process Pets
      for (const row of petsData) {
        const excelId = getFieldValue(row, ['id']);
        const registrationNo = getFieldValue(row, ['registrationNo', 'registration_no']);
        const name = String(getFieldValue(row, ['name'])).trim();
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
        const excelOwnerId = String(getFieldValue(row, ['ownerId', 'owner_id']));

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
          // Compare fields for skip check
          const petIsSame =
            existingPet.registrationNo === registrationNo &&
            existingPet.name === name &&
            existingPet.species === species &&
            existingPet.breed === breed &&
            existingPet.age === age &&
            existingPet.weight === weight &&
            existingPet.gender === gender &&
            existingPet.color === color &&
            existingPet.microchipId === microchipId &&
            existingPet.avatar === avatar &&
            existingPet.allergies === allergies &&
            existingPet.complications === complications &&
            existingPet.isActive === isActive &&
            existingPet.ownerId === dbOwnerId;

          if (petIsSame) {
            petMapping[String(excelId || existingPet.id)] = existingPet.id;
            skipped++;
          } else {
            const updatedPet = await tx.pet.update({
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
            petMapping[String(excelId || existingPet.id)] = updatedPet.id;
            updated++;
          }
        } else {
          const newPet = await tx.pet.create({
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
          petMapping[String(excelId || newPet.id)] = newPet.id;
          added++;
        }
      }

      // 6.3 Process Vaccinations
      for (const row of vaxData) {
        const excelId = getFieldValue(row, ['id']);
        const vaccineName = String(getFieldValue(row, ['vaccineName', 'vaccine_name'])).trim();
        const dateAdministered = parseExcelDate(getFieldValue(row, ['dateAdministered', 'date_administered']))!;
        const nextDueDate = parseExcelDate(getFieldValue(row, ['nextDueDate', 'next_due_date']));
        const batchNumber = getFieldValue(row, ['batchNumber', 'batch_number']) || null;
        const veterinarian = getFieldValue(row, ['veterinarian']) || null;
        const notes = getFieldValue(row, ['notes']) || null;
        const createdAt = parseExcelDate(getFieldValue(row, ['createdAt', 'created_at'])) || new Date();
        const updatedAt = parseExcelDate(getFieldValue(row, ['updatedAt', 'updated_at'])) || new Date();
        const excelPetId = String(getFieldValue(row, ['petId', 'pet_id']));

        // Map petId
        const dbPetId = petMapping[excelPetId] || excelPetId;

        // Match existing vaccination record
        let existingVax = null;
        if (excelId) {
          existingVax = await tx.vaccination.findUnique({ where: { id: String(excelId) } });
        }
        if (!existingVax) {
          // Fallback duplicate check: same pet, vaccineName, and datesEqual dateAdministered
          existingVax = await tx.vaccination.findFirst({
            where: {
              petId: dbPetId,
              vaccineName,
              dateAdministered: {
                gte: new Date(dateAdministered.getTime() - 1000 * 60 * 60 * 12),
                lte: new Date(dateAdministered.getTime() + 1000 * 60 * 60 * 12)
              }
            }
          });
        }

        if (existingVax) {
          // Compare fields for skip check
          const vaxIsSame =
            existingVax.vaccineName === vaccineName &&
            datesEqual(existingVax.dateAdministered, dateAdministered) &&
            datesEqual(existingVax.nextDueDate, nextDueDate) &&
            existingVax.batchNumber === batchNumber &&
            existingVax.veterinarian === veterinarian &&
            existingVax.notes === notes &&
            existingVax.petId === dbPetId;

          if (vaxIsSame) {
            skipped++;
          } else {
            await tx.vaccination.update({
              where: { id: existingVax.id },
              data: {
                vaccineName,
                dateAdministered,
                nextDueDate,
                batchNumber,
                veterinarian,
                notes,
                createdAt,
                updatedAt,
                petId: dbPetId
              }
            });
            updated++;
          }
        } else {
          await tx.vaccination.create({
            data: {
              id: excelId ? String(excelId) : undefined,
              vaccineName,
              dateAdministered,
              nextDueDate,
              batchNumber,
              veterinarian,
              notes,
              createdAt,
              updatedAt,
              petId: dbPetId
            }
          });
          added++;
        }
      }

      // 6.4 Process Medical Records
      for (const record of mergedMedicalRecords) {
        const excelId = record.id;
        const patientHistory = record.patientHistory;
        const diagnosis = record.diagnosis;
        const treatment = record.treatment;
        const prescription = record.prescription;
        const veterinarian = record.veterinarian;
        const visitDate = record.visitDate!;
        const followUpDate = record.followUpDate;
        const notes = record.notes;
        const createdAt = record.createdAt || new Date();
        const updatedAt = record.updatedAt || new Date();
        const excelPetId = record.petId!;

        // Map petId
        const dbPetId = petMapping[excelPetId] || excelPetId;

        // Match existing medical record
        let existingRec = null;
        if (excelId) {
          existingRec = await tx.medicalRecord.findUnique({ where: { id: String(excelId) } });
        }
        if (!existingRec) {
          // Fallback duplicate check: same pet, visitDate, and matching diagnosis/treatment
          existingRec = await tx.medicalRecord.findFirst({
            where: {
              petId: dbPetId,
              visitDate: {
                gte: new Date(visitDate.getTime() - 1000 * 60 * 60 * 12),
                lte: new Date(visitDate.getTime() + 1000 * 60 * 60 * 12)
              },
              OR: [
                diagnosis ? { diagnosis } : undefined,
                treatment ? { treatment } : undefined
              ].filter(Boolean) as any
            }
          });
        }

        if (existingRec) {
          // Compare fields for skip check
          const recIsSame =
            existingRec.patientHistory === patientHistory &&
            existingRec.diagnosis === diagnosis &&
            existingRec.treatment === treatment &&
            existingRec.prescription === prescription &&
            existingRec.veterinarian === veterinarian &&
            datesEqual(existingRec.visitDate, visitDate) &&
            datesEqual(existingRec.followUpDate, followUpDate) &&
            existingRec.notes === notes &&
            existingRec.petId === dbPetId;

          if (recIsSame) {
            skipped++;
          } else {
            await tx.medicalRecord.update({
              where: { id: existingRec.id },
              data: {
                patientHistory,
                diagnosis: diagnosis || existingRec.diagnosis,
                treatment: treatment || existingRec.treatment,
                prescription,
                veterinarian,
                visitDate,
                followUpDate,
                notes,
                createdAt,
                updatedAt,
                petId: dbPetId
              }
            });
            updated++;
          }
        } else {
          await tx.medicalRecord.create({
            data: {
              id: excelId ? String(excelId) : undefined,
              patientHistory,
              diagnosis: diagnosis || '',
              treatment: treatment || '',
              prescription,
              veterinarian,
              visitDate,
              followUpDate,
              notes,
              createdAt,
              updatedAt,
              petId: dbPetId
            }
          });
          added++;
        }
      }
    });

    // 7. Success response
    return NextResponse.json({
      success: true,
      message: 'Clinic database backup restored successfully!',
      stats: {
        processed: totalProcessed,
        added,
        updated,
        skipped,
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
