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

const MEDICINE_COLUMNS = [
  'id',
  'name',
  'category',
  'description',
  'quantity',
  'unit',
  'price',
  'expiryDate',
  'manufacturer',
  'batchNumber',
  'minStock',
  'isActive',
  'createdAt',
  'updatedAt'
];

export async function GET() {
  try {
    // 1. Authenticate and check Admin role
    const session = await getSession();
    if (!session || session.role !== 'ADMIN') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
    }

    // 2. Fetch data from database
    const [users, pets, medicines] = await Promise.all([
      prisma.user.findMany(),
      prisma.pet.findMany(),
      prisma.medicine.findMany()
    ]);

    // 3. Format data (convert Date objects to ISO strings, keep other types as is)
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

    const formattedMedicines = medicines.map(med => ({
      ...med,
      createdAt: med.createdAt.toISOString(),
      updatedAt: med.updatedAt.toISOString(),
      expiryDate: med.expiryDate ? med.expiryDate.toISOString() : '',
      description: med.description || '',
      manufacturer: med.manufacturer || '',
      batchNumber: med.batchNumber || ''
    }));

    // 4. Create Workbook and Sheets
    const wb = XLSX.utils.book_new();

    const wsUsers = XLSX.utils.json_to_sheet(formattedUsers, { header: USER_COLUMNS });
    const wsPets = XLSX.utils.json_to_sheet(formattedPets, { header: PET_COLUMNS });
    const wsMedicines = XLSX.utils.json_to_sheet(formattedMedicines, { header: MEDICINE_COLUMNS });

    // Append sheets to workbook
    XLSX.utils.book_append_sheet(wb, wsUsers, 'Users');
    XLSX.utils.book_append_sheet(wb, wsPets, 'Pets');
    XLSX.utils.book_append_sheet(wb, wsMedicines, 'Medicines');

    // 5. Generate Excel file buffer
    // write to a buffer in node.js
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

    // 6. Return standard download response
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
