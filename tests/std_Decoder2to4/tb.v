module tb;
  reg i0, i1, en;
  wire [3:0] y;
  reg [3:0] expected;
  integer i, errors;

  std_Decoder2to4 dut (
    .I0(i0), .I1(i1), .EN(en),
    .Y0(y[0]), .Y1(y[1]), .Y2(y[2]), .Y3(y[3])
  );

  initial begin
    errors = 0;
    for (i = 0; i < 8; i = i + 1) begin
      {en, i1, i0} = i[2:0];
      #1;
      expected = en ? (4'b0001 << {i1, i0}) : 4'b0000;
      if (y !== expected) begin
        errors = errors + 1;
        $display("FAIL: I0=%b I1=%b EN=%b expected %b, got %b", i0, i1, en, expected, y);
      end
    end
    if (errors == 0) $display("PASS: all 8 cases");
    else $fatal(1, "%0d failures", errors);
    $finish;
  end
endmodule
