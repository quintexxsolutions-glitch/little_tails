import { NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { getSession } from '@/lib/auth';
import * as XLSX from 'xlsx';

const USER_COLUMNS = [
  'id',
  'email',
  'password',
  'firstName',
  'lastName',
  'phone',
  'role',
  'avatar',
  'isActive',
  'emailVerified',
  'createdAt',
  'updatedAt'
];

const PET_COLUMNS = [
  'id',
  'registrationNo',
  'name',
  'species',
  'breed',
  'age',
  'weight',
  'gender',
  'color',
  'microchipId',
  'avatar',
  'allergies',
  'complications',
  'isActive',
  'createdAt',
  'updatedAt',
  'ownerId'
];

const VACCINATION_COLUMNS = [
  'id',
  'vaccineName',
  'dateAdministered',
  'nextDueDate',
  'batchNumber',
  'veterinarian',
  'notes',
  'createdAt',
  'updatedAt',
  'petId'
];

const MEDICAL_RECORD_COLUMNS = [
  'id',
  'patientHistory',
  'diagnosis',
  'treatment',
  'prescription',
  'veterinarian',
  'visitDate',
  'followUpDate',
  'notes',
  'createdAt',
  'updatedAt',
  'petId'
];

export async function GET() {
  try {
    // 1. Authenticate and check Admin role
    const session = await getSession();
    if (!session || session.role !== 'ADMIN') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
    }

    // 2. Fetch data from database
    const [users, pets, vaccinations, medicalRecords] = await Promise.all([
      prisma.user.findMany(),
      prisma.pet.findMany(),
      prisma.vaccination.findMany(),
      prisma.medicalRecord.findMany()
    ]);

    // 3. Format data (convert Date objects to ISO strings)
    const formattedUsers = users.map(user => ({
      ...user,
      createdAt: user.createdAt.toISOString(),
      updatedAt: user.updatedAt.toISOString(),
      email: user.email || ''
    }));

    const formattedPets = pets.map(pet => ({
      ...pet,
      createdAt: pet.createdAt.toISOString(),
      updatedAt: pet.updatedAt.toISOString(),
      weight: pet.weight !== null ? pet.weight : '',
      color: pet.color || '',
      microchipId: pet.microchipId || '',
      avatar: pet.avatar || '',
      allergies: pet.allergies || '',
      complications: pet.complications || ''
    }));

    const formattedVaccinations = vaccinations.map(vax => ({
      ...vax,
      dateAdministered: vax.dateAdministered.toISOString(),
      nextDueDate: vax.nextDueDate ? vax.nextDueDate.toISOString() : '',
      batchNumber: vax.batchNumber || '',
      veterinarian: vax.veterinarian || '',
      notes: vax.notes || '',
      createdAt: vax.createdAt.toISOString(),
      updatedAt: vax.updatedAt.toISOString()
    }));

    const formattedMedicalRecords = medicalRecords.map(rec => ({
      ...rec,
      patientHistory: rec.patientHistory || '',
      prescription: rec.prescription || '',
      veterinarian: rec.veterinarian || '',
      visitDate: rec.visitDate.toISOString(),
      followUpDate: rec.followUpDate ? rec.followUpDate.toISOString() : '',
      notes: rec.notes || '',
      createdAt: rec.createdAt.toISOString(),
      updatedAt: rec.updatedAt.toISOString()
    }));

    // 4. Create Workbook and Sheets
    const wb = XLSX.utils.book_new();

    const wsUsers = XLSX.utils.json_to_sheet(formattedUsers, { header: USER_COLUMNS });
    const wsPets = XLSX.utils.json_to_sheet(formattedPets, { header: PET_COLUMNS });
    const wsVax = XLSX.utils.json_to_sheet(formattedVaccinations, { header: VACCINATION_COLUMNS });
    
    // Duplicate MedicalRecords across all three history sheets
    const wsTreatment = XLSX.utils.json_to_sheet(formattedMedicalRecords, { header: MEDICAL_RECORD_COLUMNS });
    const wsMedical = XLSX.utils.json_to_sheet(formattedMedicalRecords, { header: MEDICAL_RECORD_COLUMNS });
    const wsFollowUp = XLSX.utils.json_to_sheet(formattedMedicalRecords, { header: MEDICAL_RECORD_COLUMNS });

    // Append sheets to workbook
    XLSX.utils.book_append_sheet(wb, wsUsers, 'Users');
    XLSX.utils.book_append_sheet(wb, wsPets, 'Pets');
    XLSX.utils.book_append_sheet(wb, wsVax, 'Vaccination History');
    XLSX.utils.book_append_sheet(wb, wsTreatment, 'Treatment History');
    XLSX.utils.book_append_sheet(wb, wsMedical, 'Medical History');
    XLSX.utils.book_append_sheet(wb, wsFollowUp, 'Follow-up Records');

    // 5. Generate Excel file buffer
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });

    // Format current date-time for the filename: PetClinic_Backup_YYYY_MM_DD_HH_MM.xlsx
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const year = now.getFullYear();
    const month = pad(now.getMonth() + 1);
    const day = pad(now.getDate());
    const hour = pad(now.getHours());
    const minute = pad(now.getMinutes());
    const filename = `PetClinic_Backup_${year}_${month}_${day}_${hour}_${minute}.xlsx`;

    // 6. Return response
    return new NextResponse(buf, {
      status: 200,
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${filename}"`
      }
    });

  } catch (error) {
    console.error('Export Backup Error:', error);
    return NextResponse.json({ error: 'Internal server error during export' }, { status: 500 });
  }
}
